import { cleanAppRefs, miniAppsIn } from "../../../packages/debug-chat/src/mini-app-links";
/**
 * Token chat: `lianki chat say | ask | read | listen` (packages/lianki-cli),
 * authenticated with an API token (lib/api-tokens.ts), held by DebugHub
 * (debug.ts calls in here). docs/lianki-dev-cli.md, "lianki chat".
 *
 *   POST /api/version/chat  Authorization: Bearer lk_…
 *        {op:"say", text, quiet?, play?:{src,title?,kind?}} → {ok, id}   (play: chat:play)
 *        {op:"say", text, quiet?, cut?}          → {ok, id}   cut: "supersede" | "interject"
 *        {op:"ask", question, options | questions, expiresAt?} → {ok, id, askId}
 *        {op:"read", limit?, afterSeq?, throughSeq?} → {ok, thread, lane, messages, ...coverage}
 *        {op:"read-ack", lastReadSeq}              → {ok, thread, lastReadSeq} explicit consumption only
 *        {op:"avatar", svg: "<svg…>" | null}     → {ok, avatar, dropped}  (chat:write)
 *        {op:"lane", state: "reader" | "left"}   → {ok, lane, state}    (chat:read; lane-registry.ts)
 *        {op:"attachment", id}                   → {ok, item, ticket, exp, path, header}  (chat:read)
 *                                                  a file on a line of this thread, its account's own;
 *                                                  the ticket is single use, 60 s (lib/inbox/thread-ticket.ts)
 *        {op:"lane", busy: boolean, stuck?}      → {ok, lane, state, busy}  the lanes manager: its agent
 *                                                  is mid-task (the page's turning ring)
 *   GET  /api/version/chat  (WebSocket) first message {type:"auth", token, history?, mode?, scope?};
 *        then {type:"say"|"ask", …}, {type:"lane", state}, {type:"read-ack",lastReadSeq}
 *        or {type:"replay",afterSeq,throughSeq?}; passive delivery never advances reads.
 *        `scope`: "system" | "all" | "owner" (a listener: does its agent get every line
 *        and the system notices, every line, or the owner's only; absent = "owner"),
 *        kept on the presence row.
 *        `mode`: "listener" (`lianki chat listen`; the default without one, but for an
 *        MCP client) or "reader" (an MCP wait, the lanes manager): the lane's mode in
 *        the lane registry (lane-registry.ts, "全员入群").
 *
 * Scope, deny by default. The main Worker's DebugSessions.chatToken
 * (lib/chat-token.ts, over the SESSIONS binding) checks the token for the
 * operation's permission, its expiry, its account and its rate limit, and
 * names the one thread the token may use: its account's own (the owner's
 * thread for the owner's account, else that user's Learning Partner thread).
 * Nothing in a request can name a thread, a node, a page or another user.
 * There is no eval, pairing, grant, inbox listing, clips or answer here (op
 * "attachment" reads one file already on a line of the thread): a token
 * socket is not a controller and none of the controller's messages reach it.
 *
 * Lines. A token's line is an agent line (`from: "agent"`, never the owner's
 * or the user's words), `via: "token"`, `tokenLane` = the token's name (and `lane`, voices.ts, when that names a known lane: codex, agy, main), its text
 * starting 【lane】, label the lane. So the owner's lanes (eval.ts listeners)
 * and pages see who posted it, and a token can never speak as the owner.
 *
 * Ask cards. A token's ask is answered only by a tap on a page of that thread
 * (debug.ts answer: pages only, never a token or controller), and the
 * `answered` event goes to that thread's pages and to the token sockets of the
 * same account and lane, and to no other listener. A read or listen of
 * another lane's (or a controller's) ask carries no answer.
 *
 * Avatars and presence (docs/dev-debug-widget.md, "Agent avatars", "Who is
 * here"). `op:"avatar"` sets the token's own picture: sanitized here
 * (svg-avatar.ts, strict allowlist, ≤ 4 KB), kept once by its SHA-256
 * (`avsvg:<sha>`), and named on the token's record (`part:<tag>`); its lines
 * then carry the reference, never the markup. The owner of the token's
 * account may rename it or set its picture from his page (`participant`,
 * debug.ts): his choice wins. Each verified call, socket and read updates the
 * record, and the host pushes the thread's presence list to its pages.
 * A call through an MCP client (x-lianki-client mcp/… or mcp-remote/…) marks
 * its lines `client: "mcp"` (the "MCP" badge).
 *
 * Revocation. A listening socket keeps the token's hash only, never the
 * secret. It closes when the main Worker says the token was revoked
 * (/internal/chat-tokens/revoked), when it expires (checked on every event
 * for it), or when a re-check (at most every RECHECK_MS, before a delivery)
 * finds it gone. No timers, no polling.
 */
import type {
  ChatMessage,
  ChatReplayRange,
  EditedEvent,
} from "../../../packages/debug-chat/src/wire";
import { type Ask, parseAsk, askText } from "../../../packages/debug-chat/src/ask";
import {
  OWNER_THREAD,
  SAY_CUTS,
  chatText,
  isSayCut,
  isUserId,
  threadFor,
} from "../../../lib/dev-eval";
import { laneOf, laneSpec, parseLineVoice } from "../../../packages/debug-chat/src/voices";
import { childShownName } from "../../../packages/debug-chat/src/child-lane";
import { type LaneRegistry, MUTED_REASON } from "./lane-registry";
import {
  type LaneScope,
  scopeRank,
  wideScope,
  widerScope,
} from "../../../packages/debug-chat/src/lane-events";
import { sanitizeAvatarSvg } from "../../../packages/debug-chat/src/svg-avatar";
import {
  type PartRecord,
  cleanPartName,
  effective,
} from "../../../packages/debug-chat/src/presence";
import { parsePlay, playRefusal, srcHost } from "../../../packages/debug-chat/src/play-audio";

export const CHAT_PATH = "/api/version/chat";
export const REVOKED_PATH = "/internal/chat-tokens/revoked";
/** A socket that has not sent its token within this long is closed. */
export const AUTH_MS = 10_000;
/** A listening socket's token is checked again before a delivery at most this often. */
export const RECHECK_MS = 5 * 60_000;
/** Sockets one token may hold open; a newer one closes the oldest. */
export const MAX_SOCKETS_PER_TOKEN = 4;
export const MAX_READ = 100;
const MAX_BODY = 16_384;
/** Close codes. */
export const TOKEN_REFUSED = 4401;
export const TOKEN_REPLACED = 4409;
const TOKEN_RE = /^lk_[0-9a-f]{64}$/;
/** A stored file's id (lib/inbox/keys.ts newInboxId). */
const ATTACHMENT_ID = /^[0-9a-f]{20}$/;

export type TokenSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readyState?: number;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
};

/** A token socket's attachment. Without `thread`, it has not authenticated yet. */
export type TokenAtt = {
  role: "token";
  at: number;
  thread?: string;
  userId?: string;
  lane?: string;
  tag?: string;
  /** The token's SHA-256: what a re-check names it by. Never the secret. */
  hash?: string;
  /** Opened by an MCP client (x-lianki-client): its presence shows the badge. */
  mcp?: true;
  /** A resident listener's socket (lane-registry.ts): its lane is a listener while one is open. */
  listener?: true;
  /** A listener whose agent hears every line (auth `scope: "all"`), and the system notices too ("system"); absent: the owner's only. */
  scope?: "all" | "system";
  until?: number | null;
  checkedAt?: number;
};

export type ChatTokenOp =
  | "say"
  | "ask"
  | "read"
  | "read-ack"
  | "listen"
  | "recheck"
  | "prepare"
  | "avatar"
  | "progress";
/** What {type:"lane"} on a socket may set (op "lane" over HTTP: reader or left only). */
export const LANE_STATES = ["reader", "listener", "left"] as const;
export type ChatTokenAnswer =
  | {
      ok: true;
      userId: string;
      owner: boolean;
      lane: string;
      id: string;
      tag: string;
      expiresAt: number | null;
    }
  | { ok: false; error: string; retryAfterMs?: number };
export type ChatTokenRpc = {
  prepareChatTurn?(req: { userId: string; input: unknown }): Promise<unknown>;
  chatToken?(req: {
    op: ChatTokenOp;
    token?: string;
    tokenHash?: string;
    client?: string;
  }): Promise<unknown>;
  /** `say --play` (lib/play-check.ts): chat:play, the flag, deny list, rate; audited. */
  playAudio?(req: Record<string, unknown>): Promise<unknown>;
  /** op "attachment" (lib/inbox/thread-ticket.ts): a single-use ticket for a file of the thread's account. */
  threadTicket?(req: { userId: string; owner: boolean; id: string }): Promise<unknown>;
};

export interface TokenHost {
  now(): number;
  rpc(): ChatTokenRpc | undefined;
  sockets(): TokenSocket[];
  post(m: ChatMessage & { thread: string }): Promise<void>;
  history(thread: string): Promise<ChatMessage[]>;
  /** Current reply switch, not a permission grant. Failure disables advisory metadata. */
  partnerStandardOn?(): Promise<boolean>;
  replay?(
    thread: string,
    afterSeq?: number,
    throughSeq?: number,
    limit?: number,
  ): Promise<ChatReplayRange>;
  acknowledgeRead?(thread: string, identity: string, lastReadSeq: number): Promise<number>;
  /** Is this (non-owner) user blocked from the chat? */
  blocked(userId: string): Promise<boolean>;
  /** The hub's storage, for the token records and avatars. */
  kv?: {
    get<T>(k: string): Promise<T | undefined>;
    put(k: string, v: unknown): Promise<void>;
  };
  /** Who is in `thread` changed: push the presence list to its pages. */
  presence?(thread: string): void;
  /** The lane registry (lane-registry.ts): modes, mutes, the system lines. Absent: none of it. */
  lanes?: LaneRegistry;
}

/** The token's record and avatar keys in the hub's storage. */
export const partKey = (tag: string) => `part:${tag}`;
export const avatarKey = (sha: string) => `avsvg:${sha}`;
/** An MCP client's x-lianki-client: `mcp/<ver> tool=…` (lianki mcp) or `mcp-remote/<ver> tool=…`. */
const MCP_CLIENT = /^mcp(?:-remote)?\/\d{1,4}\.\d{1,4}\.\d{1,4}\S{0,24} tool=lianki_[a-z_]{1,32}$/;
export const isMcpClient = (raw: unknown) =>
  typeof raw === "string" && raw.length <= 100 && MCP_CLIENT.test(raw.trim());

/** The SHA-256 of a text, hex. */
export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Who = { tag?: string; avatar?: string; mcp?: boolean };

const send = (ws: TokenSocket, msg: unknown) => {
  try {
    ws.send(JSON.stringify(msg));
  } catch {}
};
const close = (ws: TokenSocket, code: number, reason: string) => {
  try {
    ws.close(code, reason);
  } catch {}
};
export const tokenAtt = (ws: TokenSocket): TokenAtt | null => {
  try {
    const a = ws.deserializeAttachment() as { role?: unknown } | null;
    return a?.role === "token" ? (a as TokenAtt) : null;
  } catch {
    return null;
  }
};

/** A token line's text: 【lane】 first (once), within the chat's limit. */
export function laneText(lane: string, text: string): string | undefined {
  const head = `【${lane}】`;
  return chatText(text.startsWith(head) ? text : `${head}${text}`);
}

/** May this lane see the answer on this line? Only on its own ask. */
const ownsAsk = (m: ChatMessage, lane: string | undefined) =>
  m.via === "token" && lane !== undefined && m.tokenLane === lane;
/** A line as one token sees it: another lane's (or a controller's) answer left out. */
export function forLane(m: ChatMessage, lane: string | undefined): ChatMessage {
  if (!m.answer || ownsAsk(m, lane)) return m;
  const { answer: _drop, ...rest } = m;
  return rest;
}

type Verified = Extract<ChatTokenAnswer, { ok: true }>;

/** How a lane's system line names it: the owner's name for it, else its lane's (coco for codex), else the token's. */
export function laneShownName(lane: string, ownerName?: string): string {
  if (ownerName) return ownerName;
  const known = laneOf({ text: `【${lane}】` }).lane;
  // A lane's subagent (child token "claude·子1"): 「小克·子1」 (child-lane.ts).
  return (known && laneSpec(known).name) || childShownName(lane);
}
const STATUS: Record<string, number> = {
  "bad request": 400,
  unknown: 401,
  expired: 401,
  scope: 403,
  rate: 429,
};
const validSeq = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0;
/** A requested window is numeric, exclusive-after / inclusive-through; no request chooses a thread. */
export function validReadWindow(after: unknown, through: unknown): boolean {
  return (
    (after === undefined && through === undefined) ||
    (validSeq(after) && (through === undefined || (validSeq(through) && through >= after)))
  );
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export class TokenChat {
  constructor(private host: TokenHost) {}

  private async check(
    op: ChatTokenOp,
    cred: { token: string } | { tokenHash: string },
    client?: string,
  ): Promise<ChatTokenAnswer> {
    const rpc = this.host.rpc();
    if (!rpc?.chatToken) return { ok: false, error: "unavailable" };
    try {
      const a = (await rpc.chatToken({
        op,
        ...cred,
        ...(client ? { client } : {}),
      })) as ChatTokenAnswer | null;
      if (!a || typeof a !== "object") return { ok: false, error: "unavailable" };
      if (a.ok !== true)
        return { ok: false, error: String(a.error ?? "refused"), retryAfterMs: a.retryAfterMs };
      // Only what a thread can be named from: a well-formed user id.
      if (!isUserId(a.userId) || typeof a.lane !== "string" || !a.lane)
        return { ok: false, error: "unavailable" };
      return a;
    } catch (e) {
      // The error only: the request (and its token) is never logged.
      console.error(
        JSON.stringify({ msg: "debug.token-check-failed", error: String(e).slice(0, 200) }),
      );
      return { ok: false, error: "unavailable" };
    }
  }

  /** The token's thread (the dispatch thread for a `dev` holder), or null when its user is blocked. */
  private async threadOf(v: Verified): Promise<string | null> {
    const thread = threadFor({ userId: v.userId, dispatch: v.owner });
    if (thread === OWNER_THREAD) return thread;
    return (await this.host.blocked(v.userId)) ? null : v.userId;
  }

  private line(
    thread: string,
    lane: string,
    text: string,
    extra: Partial<ChatMessage> = {},
    who: Who = {},
  ) {
    // A token named after a known lane (voices.ts LANES: codex, agy, main…)
    // gets that lane's mark and voice; any other name stays a 【name】 prefix.
    const known = laneOf({ text: `【${lane}】` }).lane;
    return {
      id: crypto.randomUUID().slice(0, 8),
      from: "agent" as const,
      // A child token's lines: its own name under its parent lane's, 「小克·子1」.
      label: childShownName(lane),
      text,
      at: this.host.now(),
      thread,
      via: "token" as const,
      tokenLane: lane,
      ...(known ? { lane: known } : {}),
      ...(who.tag ? { tok: who.tag } : {}),
      ...(who.avatar ? { avatar: who.avatar } : {}),
      ...(who.mcp ? { client: "mcp" as const } : {}),
      ...extra,
    } satisfies ChatMessage & { thread: string };
  }

  /** The token's record, as it will be kept (created on its first verified use). */
  private async record(v: Verified, thread: string): Promise<PartRecord | undefined> {
    const kv = this.host.kv;
    if (!kv) return undefined;
    const r = await kv.get<PartRecord>(partKey(v.tag));
    if (r && r.id === v.id) {
      if (r.lane === v.lane && r.thread === thread && !r.revoked) return r;
      const { revoked: _r, ...rest } = r;
      return { ...rest, lane: v.lane, thread };
    }
    return { tag: v.tag, id: v.id, userId: v.userId, thread, lane: v.lane };
  }

  /** Keep a token's record (and tell the host who is here changed). */
  private async keep(r: PartRecord | undefined) {
    if (!r || !this.host.kv) return;
    await this.host.kv.put(partKey(r.tag), r);
    this.host.presence?.(r.thread);
  }

  /** Who a token's lines are from: its tag, the avatar in effect, the MCP badge. */
  private async who(v: Verified, thread: string, mcp: boolean): Promise<Who> {
    const r = await this.record(v, thread);
    if (r) await this.keep(mcp && !r.mcp ? { ...r, mcp: true } : r);
    return { tag: v.tag, avatar: r ? effective(r).avatar : undefined, mcp };
  }

  /** A muted lane (lane-registry.ts) posts nothing: the refusal, else null. */
  private async mutedRefusal(thread: string, lane: string) {
    return (await this.host.lanes?.muted(thread, lane))
      ? { error: "muted", reason: MUTED_REASON, status: 403 }
      : null;
  }

  /** The registry hears of a verified use: a reader unless it listens; the name the owner gave it shows. */
  private async seen(
    v: Verified,
    thread: string,
    input: "seen" | "listen" | "reader" = "seen",
    scope?: LaneScope,
  ) {
    const lanes = this.host.lanes;
    if (!lanes) return;
    const r = await this.host.kv?.get<PartRecord>(partKey(v.tag));
    const name = laneShownName(v.lane, r?.ownerName);
    // The lane's scope over all its live sockets (this one is attached already).
    if (input === "listen")
      await lanes.listen(thread, v.lane, this.laneScope(thread, v.lane) || scope || "owner", name);
    else await lanes.apply(thread, v.lane, { type: input }, name);
  }

  private async say(
    thread: string,
    lane: string,
    m: Record<string, unknown>,
    who: Who = {},
    cred?: { token: string } | { tokenHash: string },
  ) {
    const muted = await this.mutedRefusal(thread, lane);
    if (muted) return muted;
    const apps = cleanAppRefs(m.attachments);
    if (
      m.attachments !== undefined &&
      (!Array.isArray(m.attachments) ||
        m.attachments.length > 4 ||
        !apps ||
        m.attachments.some(
          (a: unknown) =>
            !a ||
            typeof a !== "object" ||
            (a as { type?: unknown }).type !== "app" ||
            !cleanAppRefs([a]),
        ))
    )
      return { error: "attachments must contain app references" };
    // Keep a normal link in text as well: the minimal long-term history format keeps text only.
    let body = typeof m.text === "string" ? m.text.trim() : "";
    for (const app of apps ?? []) {
      const href = `/m/${app.slug}`;
      if (!miniAppsIn(body).some((ref) => ref.slug === app.slug))
        body += `${body ? "\n" : ""}${href}`;
    }
    const text = body ? laneText(lane, body) : undefined;
    if (!text) return { error: "say needs text (at most the chat's limit)" };
    // A line's own voice (main = the cat-girl voice…), checked as on the grant path.
    const voice = m.voice === undefined ? undefined : parseLineVoice(m.voice);
    if (voice && "error" in voice) return { error: voice.error };
    // One of the two modes or nothing, like the grant path (lib/dev-eval.ts parseControllerMessage).
    if (m.cut !== undefined && !isSayCut(m.cut))
      return { error: `cut must be one of ${SAY_CUTS.join(", ")}` };
    // Parse locally; the main Worker authorizes the host, scope, feature flag and rate.
    let audio: ChatMessage["audio"];
    if (m.play !== undefined) {
      const raw = (m.play && typeof m.play === "object" ? m.play : {}) as Record<string, unknown>;
      const p = parsePlay({ src: raw.src, title: raw.title, kind: raw.kind });
      if (!p.ok) return { error: p.error };
      if (!cred) return { error: playRefusal("unavailable") };
      const refused = await this.playVerdict({
        via: "token",
        ...cred,
        host: srcHost(p.audio.src),
        kind: p.audio.kind,
      });
      if (refused) return { error: refused };
      audio = p.audio;
    }
    const line = this.line(
      thread,
      lane,
      text,
      {
        ...(apps ? { apps } : {}),
        ...(m.quiet === true ? { quiet: true as const } : {}),
        ...(voice ? { voice: m.voice as string } : {}),
        // How it cuts into the reading when it arrives live (packages/debug-chat voice.ts).
        ...(isSayCut(m.cut) ? { cut: m.cut } : {}),
        ...(audio ? { audio } : {}),
      },
      who,
    );
    await this.host.post(line);
    console.log(
      JSON.stringify({
        msg: "debug.token-say",
        lane,
        owner: thread === OWNER_THREAD,
        ...(audio ? { play: { host: srcHost(audio.src), kind: audio.kind } } : {}),
      }),
    );
    return { id: line.id };
  }

  private async ask(thread: string, lane: string, m: Record<string, unknown>, who: Who = {}) {
    const muted = await this.mutedRefusal(thread, lane);
    if (muted) return muted;
    const r = parseAsk(m, this.host.now(), () => crypto.randomUUID().slice(0, 12));
    if (!r.ok) return { error: r.error };
    const ask: Ask = r.ask;
    const text = laneText(lane, askText(ask)) ?? `【${lane}】`;
    const line = this.line(thread, lane, text, { ask }, who);
    await this.host.post(line);
    console.log(
      JSON.stringify({
        msg: "debug.token-ask",
        lane,
        askId: ask.askId,
        owner: thread === OWNER_THREAD,
      }),
    );
    return { id: line.id, askId: ask.askId };
  }

  /** null: the audio line may go; else why not (deny by default). */
  private async playVerdict(req: Record<string, unknown>): Promise<string | null> {
    const rpc = this.host.rpc();
    if (!rpc?.playAudio) return playRefusal("unavailable");
    try {
      const a = (await rpc.playAudio(req)) as { ok?: unknown; error?: unknown } | null;
      return a?.ok === true ? null : playRefusal(String(a?.error ?? "unavailable"));
    } catch (e) {
      console.error(
        JSON.stringify({ msg: "debug.token-play-failed", error: String(e).slice(0, 200) }),
      );
      return playRefusal("unavailable");
    }
  }

  /** POST /api/version/chat. */
  async http(req: Request): Promise<Response> {
    if (req.method !== "POST") return json({ ok: false, error: "POST, or a WebSocket" }, 405);
    const m = /^Bearer (lk_[0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "");
    if (!m) return json({ ok: false, error: "Authorization: Bearer lk_… required" }, 401);
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json({ ok: false, error: "too large" }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    } catch {
      return json({ ok: false, error: "expected a JSON object" }, 400);
    }
    const op = body.op;
    if (
      op !== "say" &&
      op !== "ask" &&
      op !== "read" &&
      op !== "read-ack" &&
      op !== "prepare" &&
      op !== "avatar" &&
      op !== "lane" &&
      op !== "attachment"
    )
      return json(
        {
          ok: false,
          error: 'op must be "say", "ask", "read", "read-ack", "avatar", "lane" or "attachment"',
        },
        400,
      );
    if (op === "attachment" && !ATTACHMENT_ID.test(String(body.id ?? "")))
      return json({ ok: false, error: "attachment: id must be a file id from a line" }, 400);
    if (
      (op === "read-ack" && !validSeq(body.lastReadSeq)) ||
      (op === "read" && !validReadWindow(body.afterSeq, body.throughSeq))
    )
      return json({ ok: false, error: "invalid sequence" }, 400);
    // op "lane" is a reader's word about itself: checked as a read (chat:read), so a
    // main Worker that has never heard of it answers it as before.
    const busyOp = op === "lane" && body.state === undefined && body.busy !== undefined;
    if (
      busyOp &&
      (typeof body.busy !== "boolean" ||
        (body.stuck !== undefined && typeof body.stuck !== "boolean"))
    )
      return json({ ok: false, error: "lane: busy and stuck must be true or false" }, 400);
    if (op === "lane" && !busyOp && body.state !== "reader" && body.state !== "left")
      return json({ ok: false, error: 'lane: state must be "reader" or "left"' }, 400);
    // `lianki mcp` names itself (x-lianki-client) for the audit log; the main
    // Worker keeps it only in its one known shape (lib/api-token-client.ts).
    const client = req.headers.get("x-lianki-client")?.slice(0, 100) || undefined;
    // op "attachment" reads the thread: chat:read, as read/listen (never eval).
    const v = await this.check(
      op === "lane" || op === "read-ack" || op === "attachment" ? "read" : op,
      { token: m[1] },
      client,
    );
    if (!v.ok) return refusal(v);
    const thread = await this.threadOf(v);
    if (!thread) return json({ ok: false, error: "blocked" }, 403);
    if (busyOp) return this.laneBusy(v, thread, body.busy as boolean, body.stuck === true);
    if (op === "lane") return this.laneOp(v, thread, body.state as "reader" | "left");
    if (op === "attachment") return this.attachment(v, thread, String(body.id));
    if (op === "prepare") {
      const rpc = this.host.rpc();
      if (!rpc?.prepareChatTurn) return json({ ok: false, error: "unavailable" }, 503);
      try {
        const result = await rpc.prepareChatTurn({ userId: v.userId, input: body.input });
        return json(result);
      } catch {
        return json({ ok: false, error: "unavailable" }, 503);
      }
    }
    const mcp = isMcpClient(client);
    // Any verified use puts its lane in the registry (a reader, unless a socket of it listens).
    await this.seen(v, thread);
    if (op === "avatar") return this.avatar(v, thread, body.svg);
    if (op === "read-ack") {
      if (!this.host.acknowledgeRead || !/^[0-9a-f]{16}$/.test(v.tag))
        return json({ ok: false, error: "unavailable" }, 503);
      const lastReadSeq = await this.host.acknowledgeRead(
        thread,
        `token:${v.tag}`,
        body.lastReadSeq as number,
      );
      const r = await this.record(v, thread);
      if (r)
        await this.keep({
          ...r,
          seenAt: this.host.now(),
          since: r.since ?? this.host.now(),
          ...(mcp ? { mcp: true as const } : {}),
        });
      return json({ ok: true, thread: thread === OWNER_THREAD ? "owner" : "own", lastReadSeq });
    }
    if (op === "read") {
      const partnerStandardFlow =
        (await this.host.partnerStandardOn?.().catch(() => false)) ?? false;
      const visible = (lines: ChatMessage[]) =>
        lines.map((line) => {
          const m = forLane(line, v.lane);
          if (partnerStandardFlow) return m;
          const { coordination: _coordination, ...plain } = m;
          return plain;
        });
      // A read is presence: it stays for the read window (chat.presenceReadMin).
      const r = await this.record(v, thread);
      if (r) {
        const t = this.host.now();
        const fresh = r.seenAt !== undefined && t - r.seenAt < this.readMs;
        await this.keep({
          ...r,
          seenAt: t,
          since: fresh ? (r.since ?? t) : t,
          ...(mcp ? { mcp: true as const } : {}),
        });
      }
      const n = typeof body.limit === "number" && Number.isInteger(body.limit) ? body.limit : 30;
      const limit = Math.max(1, Math.min(MAX_READ, n));
      if (this.host.replay) {
        const range = await this.host.replay(
          thread,
          body.afterSeq as number | undefined,
          body.throughSeq as number | undefined,
          limit,
        );
        return json({
          ...range,
          ok: true,
          thread: thread === OWNER_THREAD ? "owner" : "own",
          lane: v.lane,
          messages: visible(range.messages),
          partnerStandardFlow,
        });
      }
      if (body.afterSeq !== undefined) return json({ ok: false, error: "unavailable" }, 503);
      const list = (await this.host.history(thread)).slice(-limit);
      return json({
        ok: true,
        thread: thread === OWNER_THREAD ? "owner" : "own",
        lane: v.lane,
        messages: visible(list),
        partnerStandardFlow,
      });
    }
    const who = await this.who(v, thread, mcp);
    const out =
      op === "say"
        ? await this.say(thread, v.lane, body, who, { token: m[1]! })
        : await this.ask(thread, v.lane, body, who);
    if ("error" in out)
      return json(
        { ok: false, error: out.error, ...("reason" in out ? { reason: out.reason } : {}) },
        "status" in out ? out.status : 400,
      );
    return json({ ok: true, lane: v.lane, ...out });
  }

  /**
   * op "attachment" (`lianki chat attachment get <id>`): a single-use download
   * ticket (60 s) for one file posted in the token's own thread. Only an id on
   * a line of that thread (no listing, no other ids), and the main Worker
   * checks the file is that thread's account's (lib/inbox/thread-ticket.ts).
   * Every refusal reads the same, so it tells nothing about other ids.
   */
  private async attachment(v: Verified, thread: string, id: string): Promise<Response> {
    const rpc = this.host.rpc();
    if (!rpc?.threadTicket) return json({ ok: false, error: "unavailable" }, 503);
    const none = () => json({ ok: false, error: "no such attachment in this chat" }, 404);
    const lines = await this.host.history(thread);
    if (!lines.some((l) => l.attachments?.some((a) => a.id === id))) return none();
    let a: Record<string, unknown> | null;
    try {
      a = (await rpc.threadTicket({
        userId: v.userId,
        owner: thread === OWNER_THREAD,
        id,
      })) as Record<string, unknown> | null;
    } catch (e) {
      console.error(
        JSON.stringify({ msg: "debug.token-attachment-failed", error: String(e).slice(0, 200) }),
      );
      return json({ ok: false, error: "unavailable" }, 503);
    }
    if (a?.ok !== true || typeof a.ticket !== "string")
      return a?.error === "busy" ? json({ ok: false, error: "busy" }, 503) : none();
    // Ids and the lane only: never the ticket, never a name.
    console.log(
      JSON.stringify({
        msg: "debug.token-attachment",
        lane: v.lane,
        owner: thread === OWNER_THREAD,
      }),
    );
    return json({
      ok: true,
      item: a.item,
      ticket: a.ticket,
      exp: a.exp,
      // Fetch it here with the ticket in this header (never in the URL: URLs are logged).
      path: `/api/my/inbox/${id}`,
      header: "x-inbox-ticket",
    });
  }

  /**
   * op "lane": the lanes manager says its agent's lane reads only, or left
   * (its agent exited). Only the row changes; open sockets stay. "reader"
   * while a socket of the lane still listens: that one keeps it a listener
   * (as on a socket), so no "转为只读" is said of a lane that hears live.
   */
  private async laneOp(v: Verified, thread: string, state: "reader" | "left"): Promise<Response> {
    const lanes = this.host.lanes;
    const r = await this.host.kv?.get<PartRecord>(partKey(v.tag));
    const input = state === "left" ? "leave" : this.listening(thread, v.lane) ? "seen" : "reader";
    const next = await lanes?.apply(
      thread,
      v.lane,
      { type: input },
      laneShownName(v.lane, r?.ownerName),
    );
    // Flag off: nothing is kept, and the caller carries on as before.
    return json({ ok: true, lane: v.lane, state: next?.state ?? null });
  }

  /**
   * op "lane" with `busy`: the lanes manager says its agent started (true) or ended (false) a
   * task, from the agent's live output (scripts/dev/lanes-busy.ts). Only the row's busy changes,
   * no line is said; the thread's pages get the presence list again when it changed.
   */
  private async laneBusy(
    v: Verified,
    thread: string,
    busy: boolean,
    stuck: boolean,
  ): Promise<Response> {
    const r = await this.host.kv?.get<PartRecord>(partKey(v.tag));
    const next = await this.host.lanes?.apply(
      thread,
      v.lane,
      { type: "busy", busy, stuck },
      laneShownName(v.lane, r?.ownerName),
    );
    return json({
      ok: true,
      lane: v.lane,
      state: next?.state ?? null,
      busy: next ? next.busy === true : null,
    });
  }

  /** The presence read window (ms): the host sets it from live config (chat.presenceReadMin). */
  readMs = 5 * 60_000;

  /** `op:"avatar"`: set (sanitized) or clear (`svg: null`) the token's own avatar. */
  private async avatar(v: Verified, thread: string, svg: unknown): Promise<Response> {
    const r = await this.record(v, thread);
    if (!r) return json({ ok: false, error: "unavailable" }, 503);
    if (svg === null) {
      const { self: _drop, ...rest } = r;
      await this.keep(rest);
      console.log(JSON.stringify({ msg: "debug.token-avatar", lane: v.lane, cleared: true }));
      return json({ ok: true, avatar: null });
    }
    const s = sanitizeAvatarSvg(svg);
    if (!s.ok) return json({ ok: false, error: s.error }, 400);
    const sha = await this.storeAvatar(s.svg);
    await this.keep({ ...r, self: sha });
    console.log(
      JSON.stringify({ msg: "debug.token-avatar", lane: v.lane, dropped: s.dropped.length }),
    );
    return json({ ok: true, avatar: sha, dropped: s.dropped });
  }

  /** Keep a sanitized SVG once, by its SHA-256. */
  private async storeAvatar(svg: string): Promise<string> {
    const sha = await sha256Hex(svg);
    const kv = this.host.kv!;
    if ((await kv.get<string>(avatarKey(sha))) === undefined) await kv.put(avatarKey(sha), svg);
    return sha;
  }

  /** A kept avatar's SVG by its reference (GET AVATAR_PATH<sha>), or undefined. */
  async avatarSvg(sha: string): Promise<string | undefined> {
    if (!/^[0-9a-f]{64}$/.test(sha)) return undefined;
    return this.host.kv?.get<string>(avatarKey(sha));
  }

  /**
   * The owner of a token's account names it or sets its picture from his page
   * (debug.ts `participant`): only a token record whose account is `viewer`.
   * `name: null` / `avatar: null` give the agent's own back; `avatar: "auto"`
   * forces the generated mark; an SVG goes through the same sanitizer.
   * `muted: true | false` mutes its lane or lets it post again (lane-registry.ts).
   */
  async override(
    viewer: string | undefined,
    tag: unknown,
    change: { name?: unknown; avatar?: unknown; muted?: unknown },
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const kv = this.host.kv;
    if (!kv || !viewer || typeof tag !== "string" || !/^[0-9a-f]{16}$/.test(tag))
      return { ok: false, error: "not found" };
    const r = await kv.get<PartRecord>(partKey(tag));
    if (!r || r.revoked || r.userId !== viewer) return { ok: false, error: "not found" };
    if (change.muted !== undefined && typeof change.muted !== "boolean")
      return { ok: false, error: "muted: true or false" };
    let next: PartRecord = { ...r };
    if (change.name !== undefined) {
      if (change.name === null) delete next.ownerName;
      else {
        const n = cleanPartName(change.name);
        if (!n) return { ok: false, error: "name: 1–40 characters" };
        next.ownerName = n;
      }
    }
    if (change.avatar !== undefined) {
      if (change.avatar === null) delete next.ownerAvatar;
      else if (change.avatar === "auto") next.ownerAvatar = "auto";
      else {
        const s = sanitizeAvatarSvg(change.avatar);
        if (!s.ok) return { ok: false, error: s.error };
        next = { ...next, ownerAvatar: await this.storeAvatar(s.svg) };
      }
    }
    await this.keep(next);
    // Mute (lane-registry.ts): its lane keeps reading and listening, and cannot post.
    if (typeof change.muted === "boolean")
      await this.host.lanes?.apply(
        r.thread,
        r.lane,
        { type: "mute", muted: change.muted },
        laneShownName(r.lane, next.ownerName),
      );
    return { ok: true };
  }

  /** A new socket at GET /api/version/chat (debug.ts has accepted it). */
  opened(ws: TokenSocket, client?: string | null) {
    ws.serializeAttachment({
      role: "token",
      at: this.host.now(),
      ...(isMcpClient(client) ? { mcp: true as const } : {}),
    } satisfies TokenAtt);
  }

  /** A message on a token socket. */
  async message(ws: TokenSocket, a: TokenAtt, raw: string | ArrayBuffer): Promise<void> {
    let m: Record<string, unknown> | null = null;
    if (typeof raw === "string" && raw.length <= MAX_BODY)
      try {
        const j = JSON.parse(raw) as unknown;
        if (j && typeof j === "object" && !Array.isArray(j)) m = j as Record<string, unknown>;
      } catch {}
    if (!a.thread) return this.auth(ws, a, m);
    if (!(await this.fresh(ws, a))) return;
    if (m?.type === "answer")
      return send(ws, {
        type: "error",
        error: "answers come only from a tap on a page; a token cannot answer",
      });
    if (m?.type === "lane") return this.laneFromSocket(ws, a, m.state);
    if (m?.type === "read-ack" || m?.type === "replay") {
      if (
        (m.type === "read-ack" && !validSeq(m.lastReadSeq)) ||
        (m.type === "replay" &&
          (m.afterSeq === undefined || !validReadWindow(m.afterSeq, m.throughSeq)))
      )
        return send(ws, { type: "error", error: "invalid sequence" });
      // An explicit receipt/replay needs read permission now, never just the socket's original scopes.
      const verified = await this.check("read", { tokenHash: a.hash! });
      if (!verified.ok) {
        send(ws, { type: "error", error: verified.error });
        if (verified.error === "unknown" || verified.error === "expired")
          close(ws, TOKEN_REFUSED, verified.error);
        return;
      }
      const thread = await this.threadOf(verified);
      if (!thread || thread !== a.thread) return close(ws, TOKEN_REFUSED, "refused");
      if (m.type === "read-ack") {
        if (!this.host.acknowledgeRead || !/^[0-9a-f]{16}$/.test(verified.tag))
          return send(ws, { type: "error", error: "unavailable" });
        const lastReadSeq = await this.host.acknowledgeRead(
          thread,
          `token:${verified.tag}`,
          m.lastReadSeq as number,
        );
        return send(ws, { type: "read-ack", lastReadSeq });
      }
      if (!this.host.replay) return send(ws, { type: "error", error: "unavailable" });
      const range = await this.host.replay(
        thread,
        m.afterSeq as number,
        m.throughSeq as number | undefined,
      );
      return send(ws, {
        ...range,
        thread: thread === OWNER_THREAD ? "owner" : "own",
        messages: range.messages.map((line) => forLane(line, verified.lane)),
      });
    }

    if (m?.type !== "say" && m?.type !== "ask")
      return send(ws, {
        type: "error",
        error: 'a token socket sends only {"type":"say"}, {"type":"ask"} or {"type":"lane"}',
      });
    const v = await this.check(m.type, { tokenHash: a.hash! });
    if (!v.ok) {
      send(ws, {
        type: "error",
        error: v.error,
        ...(v.retryAfterMs ? { retryAfterMs: v.retryAfterMs } : {}),
      });
      if (v.error === "unknown" || v.error === "expired") close(ws, TOKEN_REFUSED, v.error);
      return;
    }
    const thread = await this.threadOf(v);
    // The thread is the one this socket authenticated for; an account cannot change hands.
    if (thread !== a.thread) return close(ws, TOKEN_REFUSED, "refused");
    const who = await this.who(v, thread, a.mcp === true);
    const out =
      m.type === "say"
        ? await this.say(thread, v.lane, m, who, { tokenHash: a.hash! })
        : await this.ask(thread, v.lane, m, who);
    if ("error" in out)
      return send(ws, {
        type: "error",
        error: out.error,
        ...("reason" in out ? { reason: out.reason } : {}),
      });
    send(ws, m.type === "say" ? { type: "sent", ...out } : { type: "asked", ...out });
  }

  /** {type:"lane", state}: this socket listens live, reads only, or its agent left. */
  private async laneFromSocket(ws: TokenSocket, a: TokenAtt, state: unknown) {
    if (!(LANE_STATES as readonly unknown[]).includes(state))
      return send(ws, {
        type: "error",
        error: 'lane: state must be "listener", "reader" or "left"',
      });
    const listener = state === "listener";
    const { listener: _l, scope: _s, ...rest } = a;
    ws.serializeAttachment({
      ...rest,
      ...(listener ? { listener: true as const } : {}),
      ...(listener && a.scope ? { scope: a.scope } : {}),
    } satisfies TokenAtt);
    const lanes = this.host.lanes;
    let next = null;
    if (lanes && a.lane) {
      const r = a.tag ? await this.host.kv?.get<PartRecord>(partKey(a.tag)) : undefined;
      const name = laneShownName(a.lane, r?.ownerName);
      // Reading only while another socket of the lane still listens: that one keeps it a
      // listener (its scope: the remaining sockets').
      const others = this.laneScope(a.thread!, a.lane, ws);
      if (state === "reader" && others) next = await lanes.listen(a.thread!, a.lane, others, name);
      else if (listener)
        next = await lanes.listen(
          a.thread!,
          a.lane,
          this.laneScope(a.thread!, a.lane) || "owner",
          name,
        );
      else
        next = await lanes.apply(
          a.thread!,
          a.lane,
          { type: state === "left" ? "leave" : "reader" },
          name,
        );
    }
    send(ws, { type: "lane", state: next?.state ?? null });
  }

  /** Does another open socket of this lane (in this thread) listen? */
  listening(thread: string, lane: string, except?: unknown): boolean {
    return this.laneScope(thread, lane, except) !== false;
  }

  /** The lane's effective scope over its open listening sockets (the widest: system > all > owner); false: none listens. */
  laneScope(thread: string, lane: string, except?: unknown): LaneScope | false {
    let out: LaneScope | false = false;
    for (const { ws, a } of this.authed(thread)) {
      if (ws === except || a.lane !== lane || !a.listener) continue;
      out = widerScope(out || "owner", a.scope ?? "owner");
    }
    return out;
  }

  /**
   * A token socket closed (debug.ts webSocketClose): if it was its lane's last
   * listener, the lane turns reader after the grace (lane-registry.ts).
   */
  async closed(ws: TokenSocket, a: TokenAtt) {
    if (!a.listener || !a.thread || !a.lane || !this.host.lanes) return;
    const others = this.laneScope(a.thread, a.lane, ws);
    // Another socket still listens: the lane stays live; only a narrowing is (graced) news.
    if (others && scopeRank(others) >= scopeRank(a.scope)) return;
    const r = a.tag ? await this.host.kv?.get<PartRecord>(partKey(a.tag)) : undefined;
    const name = laneShownName(a.lane, r?.ownerName);
    if (others) await this.host.lanes.listen(a.thread, a.lane, others, name);
    else await this.host.lanes.unlisten(a.thread, a.lane, name);
  }

  /** The alarm: listeners past their grace turn reader (unless one came back). */
  async laneSweep() {
    await this.host.lanes?.sweep((thread, lane) => this.laneScope(thread, lane));
  }

  private async auth(ws: TokenSocket, a: TokenAtt, m: Record<string, unknown> | null) {
    const t = this.host.now();
    if (t - a.at > AUTH_MS) return close(ws, TOKEN_REFUSED, "too slow");
    if (m?.type !== "auth" || typeof m.token !== "string" || !TOKEN_RE.test(m.token))
      return close(ws, TOKEN_REFUSED, 'first message: {"type":"auth","token":"lk_…"}');
    if (!validReadWindow(m.afterSeq, m.throughSeq)) {
      send(ws, { type: "error", error: "invalid sequence" });
      return close(ws, TOKEN_REFUSED, "invalid sequence");
    }
    const v = await this.check("listen", { token: m.token });
    if (!v.ok) {
      send(ws, {
        type: "error",
        error: v.error,
        ...(v.retryAfterMs ? { retryAfterMs: v.retryAfterMs } : {}),
      });
      return close(ws, TOKEN_REFUSED, v.error);
    }
    const thread = await this.threadOf(v);
    if (!thread) {
      send(ws, { type: "error", error: "blocked" });
      return close(ws, TOKEN_REFUSED, "blocked");
    }
    const hash = v.id;
    // A resident listener (`lianki chat listen`): it says so, or says nothing and is
    // not an MCP client (whose wait is a reader). "reader": the lanes manager, a wait.
    const listener = m.mode === "listener" || (m.mode === undefined && !a.mcp);
    // What its agent hears: every line (`lianki chat listen --everyone`), else the owner's
    // (an older client says nothing: "owner").
    // (`--system`: the system notices too.)
    const scope: LaneScope = (listener && wideScope(m.scope)) || "owner";
    const next: TokenAtt = {
      role: "token",
      at: a.at,
      ...(a.mcp ? { mcp: true as const } : {}),
      ...(listener ? { listener: true as const } : {}),
      ...(wideScope(scope) ? { scope: wideScope(scope) } : {}),
      thread,
      userId: v.userId,
      lane: v.lane,
      tag: v.tag,
      hash,
      until: v.expiresAt,
      checkedAt: t,
    };
    ws.serializeAttachment(next);
    // One token, a few sockets: the oldest goes.
    const same = this.authed().filter((s) => s.a.hash === hash && s.ws !== ws);
    for (const s of same
      .sort((x, y) => x.a.at - y.a.at)
      .slice(0, Math.max(0, same.length - MAX_SOCKETS_PER_TOKEN + 1)))
      close(s.ws, TOKEN_REPLACED, "a newer socket for this token");
    send(ws, {
      type: "ready",
      lane: v.lane,
      thread: thread === OWNER_THREAD ? "owner" : "own",
      until: v.expiresAt,
    });
    const n =
      typeof m.history === "number" && Number.isInteger(m.history)
        ? Math.min(MAX_READ, m.history)
        : 0;
    if (this.host.replay && (n > 0 || m.afterSeq !== undefined)) {
      const range = await this.host.replay(
        thread,
        m.afterSeq as number | undefined,
        m.throughSeq as number | undefined,
        n > 0 ? n : undefined,
      );
      send(ws, {
        ...range,
        thread: thread === OWNER_THREAD ? "owner" : "own",
        messages: range.messages.map((line) => forLane(line, v.lane)),
      });
    } else if (m.afterSeq !== undefined) send(ws, { type: "error", error: "unavailable" });
    else if (n > 0)
      send(ws, {
        type: "history",
        messages: (await this.host.history(thread)).slice(-n).map((x) => forLane(x, v.lane)),
      });
    // Joined: its record (the MCP badge if an MCP client opened it), and the pages hear it.
    const r = await this.record(v, thread);
    await this.keep(r && (a.mcp && !r.mcp ? { ...r, mcp: true } : r));
    await this.seen(v, thread, listener ? "listen" : "seen", scope);
    console.log(JSON.stringify({ msg: "debug.token-listen", lane: v.lane, owner: v.owner }));
  }

  /** The authenticated token sockets (closing ones left out). */
  private authed(thread?: string) {
    const out: { ws: TokenSocket; a: TokenAtt }[] = [];
    for (const ws of this.host.sockets()) {
      if (ws.readyState !== undefined && ws.readyState > 1) continue;
      const a = tokenAtt(ws);
      if (a?.thread && (thread === undefined || a.thread === thread)) out.push({ ws, a });
    }
    return out;
  }

  /** How many token sockets listen in this thread (the pages' "agent listening"). */
  count(thread: string): number {
    return this.authed(thread).length;
  }

  /** The token sockets open in `thread`, by tag (presence: reading now). */
  live(thread: string, except?: unknown): { tag: string; at: number }[] {
    return this.authed(thread)
      .filter(({ ws, a }) => ws !== except && a.tag)
      .map(({ a }) => ({ tag: a.tag!, at: a.at }));
  }

  /**
   * Is this socket's token still good? Expired: closed. Not checked for
   * RECHECK_MS: asked again; refused: closed; no answer: not delivered to now.
   */
  private async fresh(ws: TokenSocket, a: TokenAtt): Promise<boolean> {
    const t = this.host.now();
    if (a.until && a.until <= t) {
      send(ws, { type: "expired" });
      close(ws, TOKEN_REFUSED, "token expired");
      return false;
    }
    if (t - (a.checkedAt ?? 0) < RECHECK_MS) return true;
    const v = await this.check("recheck", { tokenHash: a.hash! });
    if (v.ok && v.userId === a.userId) {
      ws.serializeAttachment({ ...a, checkedAt: t, until: v.expiresAt } satisfies TokenAtt);
      return true;
    }
    if (!v.ok && (v.error === "unavailable" || v.error === "rate")) return false;
    send(ws, { type: "revoked" });
    close(ws, TOKEN_REFUSED, "token refused");
    return false;
  }

  /** A chat line was posted in `m.thread`: that thread's token sockets hear it. */
  async chat(m: ChatMessage & { thread: string }) {
    // Sockets that never sent their token are closed on the way.
    const t = this.host.now();
    for (const ws of this.host.sockets()) {
      const a = tokenAtt(ws);
      if (a && !a.thread && t - a.at > AUTH_MS) close(ws, TOKEN_REFUSED, "too slow");
    }
    await Promise.all(
      this.authed(m.thread).map(async ({ ws, a }) => {
        if (await this.fresh(ws, a)) send(ws, { type: "chat", message: forLane(m, a.lane) });
      }),
    );
  }

  /** An owner line was polished: the owner thread's token sockets hear it, as listeners do. */
  async edited(out: EditedEvent) {
    await Promise.all(
      this.authed(OWNER_THREAD).map(async ({ ws, a }) => {
        if (await this.fresh(ws, a))
          send(ws, { ...out, ...(out.message ? { message: forLane(out.message, a.lane) } : {}) });
      }),
    );
  }

  /** A tap answered `line` in `thread`: only a token ask's own lane hears it. */
  async answered(thread: string, line: ChatMessage, out: unknown) {
    if (line.via !== "token" || !line.tokenLane) return;
    await Promise.all(
      this.authed(thread)
        .filter(({ a }) => a.lane === line.tokenLane)
        .map(async ({ ws, a }) => {
          if (await this.fresh(ws, a)) send(ws, out);
        }),
    );
  }

  /** POST /internal/chat-tokens/revoked {tags?, userId?}: those tokens' sockets close now. */
  async revoked(req: Request): Promise<Response> {
    if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
    let body: { tags?: unknown; userId?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "bad json" }, 400);
    }
    const tags = Array.isArray(body.tags)
      ? body.tags.filter((x): x is string => typeof x === "string" && /^[0-9a-f]{16}$/.test(x))
      : [];
    const user = isUserId(body.userId) ? body.userId : undefined;
    if (!tags.length && !user) return json({ error: "expected {tags} or {userId}" }, 400);
    let closed = 0;
    const threads = new Set<string>();
    const gone = new Set(tags);
    for (const { ws, a } of this.authed()) {
      if ((a.tag && tags.includes(a.tag)) || (user && a.userId === user)) {
        send(ws, { type: "revoked" });
        close(ws, TOKEN_REFUSED, "token revoked");
        if (a.tag) gone.add(a.tag);
        threads.add(a.thread!);
        closed++;
      }
    }
    // Their records stay (old lines keep their avatar) but leave every presence list.
    for (const tag of gone) {
      const r = await this.host.kv?.get<PartRecord>(partKey(tag));
      if (!r || r.revoked) continue;
      await this.host.kv!.put(partKey(tag), { ...r, revoked: true } satisfies PartRecord);
      threads.add(r.thread);
    }
    for (const t of threads) this.host.presence?.(t);
    console.log(JSON.stringify({ msg: "debug.token-revoked", tags: tags.length, closed }));
    return json({ ok: true, closed });
  }
}

function refusal(v: { error: string; retryAfterMs?: number }): Response {
  const status = STATUS[v.error] ?? 503;
  const retry = v.retryAfterMs
    ? { "retry-after": String(Math.ceil(v.retryAfterMs / 1000)) }
    : undefined;
  return json({ ok: false, error: v.error }, status, retry);
}
