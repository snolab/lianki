/**
 * The debug chat's wire types and the pure helpers its UI uses. The hub and
 * the sender use them too, through lib/dev-eval.ts (which re-exports them).
 * Its only import is ./node-path (no imports either), so the push Worker can
 * bundle this file.
 */

import type { Ask, AskAnswer } from "./ask";
import type { LaneId, VoiceId } from "./voices";
import type { LaneEvent } from "./lane-events";
import type { LineAudio } from "./play-audio";

export * from "./node-path";

/** Largest chat message (owner's or agent's), in characters. */
export const MAX_CHAT = 4000;

/**
 * What an approval lets a controller do: "eval" (Allow for 8 hours) runs code
 * and chats; "chat" (Allow chat for 30 days) only chats — it hears the owner's
 * messages and may `say`, but cannot eval.
 */
export type Scope = "eval" | "chat";

/**
 * Who wrote a line, as far as the hub knows, for the chat's avatars. Never
 * the email: `id` is a short hash of the user id (or of the email when there
 * is no id), so the fallback avatar keeps one colour without exposing it.
 */
export type Sender = {
  /** hashId(user id), the fallback avatar's colour seed. */
  id?: string;
  /** Display name, for the avatar's alt text and initial. */
  name?: string;
  /**
   * Picture URLs in fallback order: the app's own avatar, then the sign-in
   * provider's image. Each that fails to load falls through to the next, and
   * after the last to the initial in a coloured circle.
   */
  avatars?: string[];
};

/**
 * One line of a chat thread, as the hub stores and sends it. `thread` is
 * "owner" or a friend's user id; `email` is the friend's, on their thread.
 * `label` is the page's path and user agent (or the agent's name). `sender`
 * (optional; absent on older lines and on the agent's) draws the avatar.
 */
export type ChatMessage = {
  /** Authored by the Learning Partner's hub, never copied from a page/token request. */
  coordination?: import("../../../lib/partner-coordination").PartnerCoordination;
  /** Current durable thread version; identity and logical display time remain stable. */
  seq?: number;
  removed?: true;
  id: string;
  from: "owner" | "friend" | "agent";
  label: string;
  text: string;
  at: number;
  thread?: string;
  email?: string;
  sender?: Sender;
  /**
   * A line posted with an API token (`lianki chat`, workers/push/src/token-chat.ts):
   * `via: "token"`, and `tokenLane` is the token's name, which the text also
   * starts with as 【name】 (and `lane` is set when that name is a known lane,
   * voices.ts). Stamped by the hub only. An ask card on such a line is
   * answered to that token lane alone.
   */
  via?: "token";
  tokenLane?: string;
  /** A token line: the token's short tag (lib/api-tokens.ts tagOf), what presence entries are keyed by. */
  tok?: string;
  /**
   * A token line's own avatar when it set one (svg-avatar.ts): the SHA-256 of
   * its sanitized SVG, fetched by reference (AVATAR_PATH), never inline.
   * Absent: the generated mark (autoMark) from its name.
   */
  avatar?: string;
  /** "mcp": posted through an MCP client (`lianki mcp`, the remote MCP): the "MCP" badge. */
  client?: "mcp";
  /**
   * The state-tree node an agent line comes from ("/words/prefetch"; absent =
   * the main thread). Shown as a muted subtitle under the agent's avatar.
   */
  taskPath?: string;
  /** The node's assignee that wrote an agent line (≤ MAX_AGENT_ID). */
  agentId?: string;
  /**
   * The node the line is addressed to (absent or "/" = the main thread): the
   * owner's "@/words › prefetch …", or one agent's line to another node.
   */
  to?: string;
  /**
   * "stt": the owner's line came from the widget's own mic — an STT final
   * sent as heard, or sent unchanged. Absent = typed (or dictation edited
   * before sending). Only such a line may be polished by the agent (`edit`).
   */
  source?: LineSource;
  /** The STT text as first heard, kept once the agent has polished the line. */
  raw?: string;
  /** Set when the agent polished the line: when, by which agent, and how many times. */
  edited?: EditMark;
  /** The agent summarised a run of voice lines starting here (SummaryMark); `text` is the summary. */
  summary?: SummaryMark;
  /** This voice line is inside a summary that starts at that line: hidden, still kept. */
  collapsedInto?: string;
  /**
   * The agent merged a run of his voice lines starting here into one fluent
   * passage (PassageMark); `text` is the passage, `raw` every line as heard.
   * The other lines carry `collapsedInto`. Undo restores them all.
   */
  passage?: PassageMark;
  /**
   * An owner voice line kept aside as an echo (lib/echo-match.ts,
   * lib/echo-reports.ts; flag voice.echo-dedupe) — the copy of `of` heard
   * from his other device, or of a line read aloud. Never in the thread's
   * lines: only in the hub's `echo:<id>` store and, when `shown`, in the
   * `echo` / `echoes` frames to his pages. Undo (unmerge with its id) posts it.
   */
  echo?: EchoMark;
  /** On a passage's first line, hub-side: what it read before the merge, for the undo. */
  premerge?: { text: string; raw?: string; edited?: EditMark };
  /**
   * Stamped by the hub only, with flag `stt.merge` on (voice-merge.ts): an owner's
   * voice line the next utterance may amend. Absent = always a new line.
   */
  mergeable?: true;
  /** Stamped by the hub: the merged passage ended, so nothing more joins it and polish may read it. */
  settled?: true;
  /**
   * A merged line: the utterances it was made from, as heard, oldest first.
   * `raw` is their text joined; `id` and `at` are the first one's. Undo splits it back.
   */
  parts?: MergedPart[];
  /**
   * The realtime reading and independent whole-recording recognition, with provenance.
   * Continuous passages take the whole reading before polish; deliberate PTT keeps
   * the signed realtime body until polish. Cloud-only prefixes are marked partial.
   */
  recheck?: RecheckMark;
  /**
   * A voice line's timestamps on the sender's clock (VoiceTiming; the page's
   * latency record, packages/debug-chat/src/latency.ts). Optional: older pages
   * send none, and an older hub drops it.
   */
  timing?: VoiceTiming;
  /** A voice line's recognizer (SttTag): which route and engine made its text. Dev-only in the UI. */
  stt?: SttTag;
  /**
   * An agent line sent with `say --quiet` (FYI, progress, deploy notices):
   * shown, never read aloud. Only ever `true`; the hub drops anything else.
   */
  quiet?: true;
  /**
   * An agent line sent with `say --supersede` or `--interject`: how its
   * reading cuts into the one under way when it arrives live (voice.ts).
   * "supersede": the same lane's line being read stops and that lane's
   * unread lines go. "interject": the line being read pauses, this one is
   * read next, then the paused one goes on. Shown as usual; history never
   * triggers it. The hub refuses any other value.
   */
  cut?: "supersede" | "interject";
  /**
   * The lane an agent line is from (voices.ts LANES: "main", "codex",
   * "agy"; `say --lane`): its avatar, name tag and voice. Absent = a
   * `【lane】` prefix in the text says it, else none (looks as before).
   */
  lane?: LaneId;
  /**
   * The voice to read it in (`say --voice`): a table id (voices.ts VOICES) or
   * a line's own (voices.ts parseLineVoice: device:, melo:, aura:, eleven:).
   * Absent = its lane's.
   */
  voice?: VoiceId | (string & {});
  /**
   * Audio to play on this line (`say --play <src>`; play-audio.ts, li-player.ts;
   * docs/li-sound-hub.md, "Playing audio from an agent"): checked by the hub,
   * played only by the page. Absent = none.
   */
  audio?: LineAudio;
  /**
   * The mic's wake-word mode when the owner sent the line (docs/wake-word.md):
   * "active", or "passive" (it came through "Linky"). Absent = the mic was
   * off. The chat lane sets it with {type: "wake", mode}.
   */
  wake?: "active" | "passive";
  /** Why the mic is in that mode (wake.ts WakeReason). */
  wakeReason?: string;
  /**
   * The Mac's speaker check on a voice line (SpeakerTag; docs/local-stt.md,
   * "Voiceprint"), as the owner's page reported it. Only on `source: "stt"`
   * lines; absent when the line went through the cloud or nothing is enrolled.
   */
  speaker?: SpeakerTag;
  /**
   * What the sender attached from the page with the input's + menu
   * (attach.ts): the text selected on the page, and where. Owner and friend
   * lines only; checked by cleanContext, so it is never more than its limits.
   */
  context?: ChatContext;
  /**
   * Files sent with the line (the + menu's File / Photo, paste, drop): the
   * host's upload ids and what each is. Never the bytes: the host stores
   * them and says where to fetch them (ChatFiles.url). Checked by
   * cleanAttachments. Any signed-in account's line; on a non-owner thread the
   * hub keeps only ids that account owns (lib/inbox/thread-files.ts).
   */
  attachments?: AttachmentRef[];
  /** Safe mini app references normalized from agent app attachments; HTML is never on a chat line. */
  apps?: { type: "app"; slug: string }[];
  /**
   * Where a voice line was spoken: the page's path and title and the text on
   * its screen (cleanScene). Only on `source: "stt"` lines; what the agent's
   * polish may draw on (polish.ts), so it fixes words from context, not guesses.
   */
  scene?: SttScene;
  /**
   * Stamped by the hub only (workers/push/src/debug.ts `say`): an agent line
   * said in the owner's thread by a pairing he approved. It alone lets a line
   * use the HTML subset (rich-text.ts lineTier). Never read from what a sender
   * sends, and absent on friends' lines, the partner AI's and older lines.
   */
  ownerGrant?: true;
  /**
   * `source: "eta"` lines only: the state-tree node whose estimate ran out,
   * and that estimate (lib/eta-ping.ts). Automatic, never the owner speaking.
   */
  eta?: {
    id: string;
    etaAt: number;
    /** Which line (lib/eta-ping.ts EtaPingKind); absent: "due". */
    kind?: string;
    /** "due" / "main": the receipt code a lane acks with (`progress.ts ack <code>`). */
    code?: string;
    /** "main" / "blocked": the lane (or "owner") it is for. */
    lane?: string;
    /** "blocked": the specific agent in that lane it waits on ("coco"). */
    agent?: string;
    /** "reply": the reminder line (its id) this agent's reply answers. */
    re?: string;
  };
  /**
   * Stamped by the hub only (workers/push/src/lane-registry.ts): a system line
   * about a lane (joined, listening live, read-only, left, muted; lane-events.ts).
   * Its text is in the thread's language; a page shows it in its own.
   */
  laneEvent?: LaneEvent;
  /** An agent line that asks: the question(s) and their options (ask.ts). */
  ask?: Ask;
  /** Its answer, stamped by the hub from a tap on a page (ask.ts). */
  answer?: AskAnswer;
  /**
   * Stamped by the hub only: the thread's owner deleted this line
   * (lib/chat-redact.ts). `text` is the placeholder REDACTED_TEXT; a page
   * shows its own word for it. Nothing else of the line is kept.
   */
  redacted?: { at: number };
};

/** The hub telling pages and listeners that an ask was answered by a tap. */
export type AnsweredEvent = {
  /** Full current version, so a missed prior patch cannot lose state. */
  message?: ChatMessage;
  seq?: number;
  type: "answered";
  /** The ask's message id, and the ask's own id. */
  id: string;
  askId: string;
  answer: AskAnswer;
  /** Option labels per question, for a listener that prints it. */
  labels: Record<string, string[]>;
};

/**
 * The hub telling pages and listeners that the agent withdrew an open ask
 * (eval.ts withdraw): the card greys out, takes no tap, and is never read aloud.
 */
export type WithdrawnEvent = {
  /** Full current version, so a missed prior patch cannot lose state. */
  message?: ChatMessage;
  seq?: number;
  type: "withdrawn";
  /** The ask's message id, the ask's own id, and its thread. */
  id: string;
  askId: string;
  thread: string;
  withdrawnAt: number;
};

/**
 * The hub telling pages and listeners a line was deleted by its thread's owner
 * (lib/chat-redact.ts): `message` is all that is left of it (the placeholder).
 */
export type RedactedEvent = {
  type: "redacted";
  id: string;
  thread: string;
  seq?: number;
  message: ChatMessage;
};

/** A message updated by a WithdrawnEvent; any other message is returned as is. */
export function applyWithdrawn<M extends ChatMessage>(m: M, e: Omit<WithdrawnEvent, "type">): M {
  if (m.id !== e.id || !m.ask || m.ask.askId !== e.askId || (m.thread ?? "owner") !== e.thread)
    return m;
  if (e.message) return { ...e.message } as M;
  return { ...m, ...(e.seq === undefined ? {} : { seq: e.seq }), ask: { ...m.ask, withdrawnAt: e.withdrawnAt } };
}

/** Where an owner line came from: "stt" (the widget's mic). Absent = typed. */
export type MessageSource = "stt";
/**
 * A stored line's source: MessageSource, or "eta" — an automatic line the
 * hubs put in the owner's thread when a state-tree estimate ran out
 * (lib/eta-ping.ts). Stamped by the hub only; a page can never send it.
 */
export type LineSource = MessageSource | "eta";
/** An agent's polish of a voice line (ChatMessage.edited). */
export type EditMark = { at: number; by: string; count: number };
/** Why a voice line was kept aside as an echo (ChatMessage.echo): of which line, how alike. */
export type EchoMark = {
  at: number;
  by: string;
  reason: "echo";
  /** "self-voice": the Mac heard one of our own TTS voices (a signed `self` speaker tag, M4). */
  kind: "other-device" | "read-aloud" | "self-voice";
  /** The line it echoed ("" when a play report named none: a /words or /reader sound). */
  of: string;
  sim: number;
  /**
   * Which evidence (docs/echo-suppression.md, "The verdict"): "report" = a
   * page said it was playing these words then (lib/echo-reports.ts);
   * "landed" = the agent line or his line it copies landed lately; "self" =
   * the Mac's voiceprint said it was our own TTS voice (signed); "window" =
   * spoken while one of his pages played (or in its short tail), whatever
   * the words; "noise" = a known STT hallucination while something played
   * lately. Absent on echoes kept before play reports.
   */
  layer?: "report" | "landed" | "self" | "window" | "noise";
  /** The voice that played it (play-report.ts), with layer "report". */
  voice?: string;
  /** How long the utterance overlapped what played, ms, with layer "report". */
  overlapMs?: number;
  /** Shown collapsed on his pages (flag voice.echo-reports); absent = hidden. */
  shown?: true;
};
/**
 * The second of three readings of his speech (docs/dev-debug-widget.md, "Whisper
 * re-listens to the whole run"): `heard` the streaming STT's text (level 1), `text`
 * what Whisper read from the run's whole audio (level 2), its `engine` and `lang`.
 * A polish after it (level 3) is the line's `text` once `edited.by` is not "merge".
 */
export type RecheckMark = {
  at: number;
  engine: string;
  lang?: string;
  heard: string;
  text: string;
  heardPartial?: true;
  /** Whisper re-read only the parts from this one on (the run was longer than stt.recheckMaxSec); hub-stamped. */
  from?: number;
};

/** A second recognition candidate is metadata, never a speaker authorization. */
export function cleanRecheckMark(raw: unknown, primary?: string, stt?: SttTag): RecheckMark | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at < 0 ||
      typeof r.engine !== "string" || !STT_ENGINE.test(r.engine) ||
      typeof r.heard !== "string" || !r.heard.trim() || r.heard.length > MAX_CHAT ||
      typeof r.text !== "string" || !r.text.trim() || r.text.length > MAX_CHAT) return undefined;
  const heard = r.heard.trim();
  if (primary !== undefined && (r.heardPartial === true
    ? stt?.route !== "cloud" || r.text.trim() !== primary
    : heard !== primary)) return undefined;
  return { at: r.at, engine: r.engine, heard, text: r.text.trim(),
    ...(r.heardPartial === true ? { heardPartial: true } : {}),
    ...(typeof r.lang === "string" && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(r.lang) ? { lang: r.lang } : {}) };
}

/** One utterance of a merged line (ChatMessage.parts): its raw text and what it arrived with. */
export type MergedPart = {
  id: string;
  text: string;
  at: number;
  timing?: VoiceTiming;
  stt?: SttTag;
  speaker?: SpeakerTag;
  wake?: "active" | "passive";
  wakeReason?: ChatMessage["wakeReason"];
};
/**
 * How far back the agent may summarise: any of the owner's last
 * EDITABLE_LINES lines in the owner thread. 15, up from 5 (2026-11-14): with
 * two mics open and room echoes his lines ran past 5 before a lane could
 * answer. A polish has no such window: unrestricted, any number of times
 * (owner, 2026-11-14).
 */
export const EDITABLE_LINES = 15;
/**
 * A run of the owner's voice lines the agent summarised (room talk, someone
 * else speaking): on the run's first line, which shows the summary; the others
 * carry `collapsedInto` and are hidden on the page. Nothing is deleted: every
 * line stays stored with its text, and the first line's `raw` holds them all.
 */
export type SummaryMark = { at: number; by: string; ids: string[] };
/**
 * How many of the owner's latest lines a merge may reach back over: a run of
 * his consecutive voice lines (docs/dev-debug-widget.md, "Merged passages").
 * A default; the hub's limit.
 */
export const MERGE_LINES = 12;
/**
 * A run of the owner's consecutive voice lines the agent rewrote as ONE fluent
 * passage (his own words, connectives and fragment fixes, same meaning): on the
 * run's first line; the others carry `collapsedInto`. `ids` are oldest first.
 * Nothing is deleted, and the owner's undo restores every line as it was.
 */
export type PassageMark = { at: number; by: string; ids: string[] };
/**
 * The hub's broadcast after an agent polished a voice line: the pages and
 * listeners update that line in place (never read aloud again).
 */
export type EditedEvent = {
  /** Full current version, so a missed prior patch cannot lose state. */
  message?: ChatMessage;
  seq?: number;
  type: "edited";
  id: string;
  thread: string;
  text: string;
  raw: string;
  edited: EditMark;
  /** A merge (voice-merge.ts): every part so far. */
  parts?: MergedPart[];
  /** A merge: the utterance that just joined (the hub's answer to its `id`). */
  merged?: { id: string; text: string };
  /** A merged line re-heard by Whisper at its run's end: `text` and `raw` are its reading. */
  recheck?: RecheckMark;
  /** An undo: the lines this one goes back to, in order; the first keeps this id. */
  split?: ChatMessage[];
  /** A summary of a run of lines starting at `id` (its other lines are hidden). */
  summary?: SummaryMark;
  /** A merged passage of a run of lines starting at `id` (its other lines are hidden). */
  passage?: PassageMark;
  /** A passage undone: these lines, as they were before it, replace their copies (none hidden). */
  restored?: ChatMessage[];
};

/** The hub to the listeners: a merged passage ended, polish it now, from `raw`. */
export type PolishDueEvent = {
  type: "polish-due";
  id: string;
  thread: string;
  text: string;
  raw: string;
  parts: number;
};

/** A message updated by an EditedEvent; any other message is returned as is. */
export function applyEdit<M extends ChatMessage>(m: M, e: Omit<EditedEvent, "type">): M {
  if (m.id !== e.id || (m.thread ?? "owner") !== e.thread) return m;
  if (e.message) return { ...e.message } as M;
  return {
    ...m,
    ...(e.seq === undefined ? {} : { seq: e.seq }),
    text: e.text,
    raw: e.raw,
    edited: e.edited,
    ...(e.parts ? { parts: e.parts } : {}),
    ...(e.recheck ? { recheck: e.recheck } : {}),
    ...(e.summary ? { summary: e.summary } : {}),
    ...(e.passage ? { passage: e.passage } : {}),
  };
}

/** The list after an EditedEvent: the line changed in place, or split back into its lines. */
export function applyEditTo<M extends ChatMessage>(list: M[], e: Omit<EditedEvent, "type">): M[] {
  if (e.restored) {
    const back = new Map(e.restored.map((m) => [m.id, m]));
    return list.map((m) => {
      const r = (m.thread ?? "owner") === e.thread ? back.get(m.id) : undefined;
      return r ? ({ ...r, thread: m.thread } as M) : m;
    });
  }
  const run = e.summary ?? e.passage;
  if (run) {
    const rest = new Set(run.ids.filter((id) => id !== e.id));
    return list.map((m) =>
      (m.thread ?? "owner") === e.thread && rest.has(m.id)
        ? { ...m, collapsedInto: e.id }
        : applyEdit(m, e),
    );
  }
  if (!e.split) return list.map((m) => applyEdit(m, e));
  const split = e.split as M[];
  return list.flatMap((m) => (m.id === e.id && (m.thread ?? "owner") === e.thread ? split : [m]));
}

/**
 * Longest avatar URL the hub keeps; longer ones are dropped. Google's and
 * GitHub's are about 100. Bounded because a page's socket attachment (which
 * holds its Sender) must stay under 2 KB.
 */
export const MAX_AVATAR_URL = 300;
/** Longest display name the hub keeps. */
export const MAX_SENDER_NAME = 80;

/** A short, stable, non-reversible-enough hash (FNV-1a, 32 bits, base 36). */
export function hashId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** An avatar URL worth keeping: https only, bounded. */
export function avatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw || raw.length > MAX_AVATAR_URL) return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Sender for a signed-in user: the id seed hashed from the user id (or
 * the email, lower-cased, when there is no id), never the raw email; the
 * name cleaned; the pictures that are https URLs, in the order given.
 */
export function senderOf(who: {
  userId?: string;
  email?: string;
  name?: string | null;
  avatars?: readonly (string | null | undefined)[];
}): Sender {
  const key = who.userId || who.email?.trim().toLowerCase() || "";
  const name = (who.name ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, MAX_SENDER_NAME);
  const avatars = (who.avatars ?? []).map(avatarUrl).filter((u): u is string => !!u);
  return {
    ...(key ? { id: hashId(key) } : {}),
    ...(name ? { name } : {}),
    ...(avatars.length ? { avatars: [...new Set(avatars)].slice(0, 2) } : {}),
  };
}

/** The fallback avatar's letter: the name's first character (a whole grapheme), upper-cased. */
export function initialOf(name: string | undefined): string {
  const s = (name ?? "").trim();
  if (!s) return "?";
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const first = Seg
    ? (new Seg(undefined, { granularity: "grapheme" }).segment(s)[Symbol.iterator]().next().value
        ?.segment ?? s[0])
    : Array.from(s)[0];
  return first.toLocaleUpperCase();
}

/** Relative luminance (WCAG) of an oklch colour, clamped into sRGB. */
export function oklchLuminance(l: number, c: number, hDeg: number): number {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_);
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_);
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

/** WCAG contrast ratio of two relative luminances. */
export const contrastRatio = (y1: number, y2: number) =>
  (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);

/** The fallback avatar's lightness and chroma: oklch(0.7 0.12 <hue>). */
const AVATAR_L = 0.7;
const AVATAR_C = 0.12;
/** The two letter colours tried on it: near-black and white. */
const INK = [
  { css: "oklch(0.2 0 0)", y: oklchLuminance(0.2, 0, 0) },
  { css: "oklch(1 0 0)", y: 1 },
];

/**
 * The fallback avatar's colours for a seed (a Sender id, or any stable
 * string): the hue from a hash, so a person keeps one colour; the letter in
 * whichever ink contrasts more (at least 4.5:1 for every hue).
 */
export function avatarColors(seed: string): { bg: string; fg: string; hue: number } {
  const hue = parseInt(hashId(`avatar:${seed}`), 36) % 360;
  const y = oklchLuminance(AVATAR_L, AVATAR_C, hue);
  const ink = INK.reduce((best, i) =>
    contrastRatio(i.y, y) > contrastRatio(best.y, y) ? i : best,
  );
  return { bg: `oklch(${AVATAR_L} ${AVATAR_C} ${hue})`, fg: ink.css, hue };
}

/** What the hub tells pages: the pairing waiting for an answer, and the approved sessions. */
export type PairInfo = {
  /** Explicit remembered account/device trust; until remains only a finite execution lease. */
  persistent?: boolean;
  pair: string;
  code: string;
  label: string;
  at: number;
  until?: number;
  scope?: Scope;
  /** The page ids an approved pairing reaches; absent = all this audience's pages. */
  pages?: string[];
  /**
   * An eval request: how long Allow lasts (the hub's live config,
   * `debug.evalGrantHours`); absent from an older hub = 8 hours.
   */
  grantMs?: number;
  /** An eval request whose Allow covers every page of the owner (`debug.evalGrantPages` "all"). */
  allPages?: boolean;
};

/** An open debug page: its socket's id, current label (path…), and when it connected. */
export type PageInfo = { id: string; label: string; at: number };

/** Hiragana must be at least this share of a line's CJK characters before a line with kanji reads as Japanese. */
export const HIRAGANA_SHARE = 0.25;
/**
 * The language to read a reply in, from its script alone. Japanese is told
 * by hiragana — the particles and endings every Japanese sentence has — as a
 * real share of the CJK characters (HIRAGANA_SHARE), or any kana with no
 * kanji at all; a Chinese line that quotes a katakana shop name or a short
 * Japanese UI label stays Chinese (owner, 2026-11-15 03:1x: "不要用日语读").
 * Hangul is Korean, other Han Chinese (zh-CN), and everything else English.
 */
export function pickLang(text: string): "ja-JP" | "ko-KR" | "zh-CN" | "en-US" {
  const hira = (text.match(/\p{Script=Hiragana}/gu) ?? []).length;
  const kata = (text.match(/\p{Script=Katakana}/gu) ?? []).length;
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  if ((hira || kata) && han === 0) return "ja-JP";
  if (hira && hira / (hira + kata + han) >= HIRAGANA_SHARE) return "ja-JP";
  if (/\p{Script=Hangul}/u.test(text)) return "ko-KR";
  if (han) return "zh-CN";
  return "en-US";
}

/** An installed voice for `lang`: the exact locale first, then the same language. */
/**
 * How natural a voice sounds, higher is better. iOS lists its Eloquence
 * voices (Eddy, Flo, Grandma, …) and the novelty ones (Bahh, Bubbles,
 * Zarvox, …) first for most languages, and marks every voice `default`, so
 * "the first voice of the language" sounds robotic or silly there. Prefer
 * Premium/Enhanced, then the regular named voice (Samantha, Tingting, Kyoko).
 */
export function voiceQuality(v: { voiceURI?: string; name?: string; localService?: boolean }): number {
  const uri = (v.voiceURI ?? "").toLowerCase();
  if (uri.includes("eloquence") || uri.includes("speech.synthesis.voice.")) return 0;
  if (uri.includes("premium")) return 4;
  if (uri.includes("enhanced")) return 3;
  if (uri.includes("siri")) return 3;
  return 2;
}

export function pickVoice<
  V extends { lang: string; default?: boolean; voiceURI?: string; name?: string },
>(voices: readonly V[], lang: string): V | undefined {
  const norm = (l: string) => l.replace(/_/g, "-").toLowerCase();
  const want = norm(lang);
  const base = want.split("-")[0];
  const exact = voices.filter((v) => norm(v.lang) === want);
  const same = voices.filter((v) => norm(v.lang).split("-")[0] === base);
  const pool = exact.length ? exact : same;
  const best = Math.max(-1, ...pool.map(voiceQuality));
  const top = pool.filter((v) => voiceQuality(v) === best);
  return top.find((v) => v.default) ?? top[0];
}

/**
 * A page label ("<path> [pwa ]<user agent>") split for the chat's page list:
 * the path, and a short device hint like "pwa · Android" or "iPhone".
 */
export function pageParts(label: string): { path: string; device: string } {
  const [path = "", ...rest] = label.split(" ");
  const ua = rest.join(" ");
  const pwa = rest[0] === "pwa";
  const device =
    [
      ["iPhone", /iPhone/],
      ["iPad", /iPad/],
      ["Android", /Android/],
      ["Mac", /Macintosh|Mac OS X/],
      ["Windows", /Windows/],
      ["Linux", /Linux|X11/],
    ].find(([, re]) => (re as RegExp).test(ua))?.[0] ?? "";
  return {
    path: path.startsWith("/") ? path : "/",
    device: [pwa ? "pwa" : "", device as string].filter(Boolean).join(" · "),
  };
}

/** The words for an eval grant's sentence (UiStrings pairEval…grantDays; English when absent). */
export type GrantWords = {
  pairEval: string;
  pairEvalAll: string;
  grantHour: string;
  grantHours: string;
  grantDays: string;
};
const GRANT_EN: GrantWords = {
  pairEval: "{label} wants to run code on your pages for {time}.",
  pairEvalAll: "{label} wants to run code on all your pages, on every device, for {time}.",
  grantHour: "1 hour",
  grantHours: "{n} hours",
  grantDays: "{n} days",
};
/** An eval grant from a hub that does not say its length: 8 hours. */
const DEFAULT_GRANT_MS = 8 * 60 * 60_000;

/**
 * A grant length for people: whole days from 2 days up ("30 days"), else
 * hours ("8 hours", "1 hour"), from the localized patterns (`{n}` is the number).
 */
export function grantLength(ms: number, w: GrantWords = GRANT_EN): string {
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  if (hours === 1) return w.grantHour;
  if (hours >= 48 && hours % 24 === 0) return w.grantDays.replaceAll("{n}", String(hours / 24));
  return w.grantHours.replaceAll("{n}", String(hours));
}

/**
 * What Allow grants, in one sentence (the requester declared its scope when it
 * knocked; an eval request carries the grant's length and page scope from the
 * hub's live config).
 */
export function pairSentence(
  p: Pick<PairInfo, "label" | "scope" | "grantMs" | "allPages">,
  friend: boolean,
  w: GrantWords = GRANT_EN,
): string {
  if (friend) return `${p.label} wants to preview a change on this page for 1 hour.`;
  if (p.scope === "chat") return `${p.label} wants to chat with you for 30 days.`;
  const ms = typeof p.grantMs === "number" && p.grantMs > 0 ? p.grantMs : DEFAULT_GRANT_MS;
  return (p.allPages ? w.pairEvalAll : w.pairEval)
    .replaceAll("{label}", p.label)
    .replaceAll("{time}", grantLength(ms, w));
}

/** The pairing modal's Allow button, for the pages ticked. */
export function allowLabel(ticked: number, total: number, selfTicked: boolean): string {
  if (total > 1 && ticked === total) return "Authorize all pages";
  if (ticked === 1 && selfTicked) return "Authorize this page";
  return ticked === 1 ? "Authorize 1 page" : `Authorize ${ticked} pages`;
}

/**
 * The feature's user-facing name in English. Every English string that names
 * it reads this one constant (the app's i18n file imports it too). Internally
 * the feature is still "debug" (docs/dev-debug-widget.md, "Naming").
 */
export const AGENT_NAME_EN = "Learning Partner";

/**
 * The chat's user-facing strings that name the feature. The host passes them
 * localized (app/components/learning-partner.content.ts); `{name}` is
 * replaced with `name`. English defaults here, so the widget works alone.
 */
export type ChatStrings = {
  name: string;
  /** The chat box's aria-label. */
  chatWith: string;
  /** Input placeholder and aria-label while the agent is online. */
  message: string;
  /** Input placeholder while it is offline. */
  offline: string;
  /** After a message sent while offline. */
  waiting: string;
  /** Tooltip on `waiting`. */
  waitingTitle: string;
  /** The speaker shown before your own lines. */
  you: string;
  /** The empty log's hint. */
  hint: string;
  /** The connection status (pill tooltip, menu) with the agent listening; `{n}` = listeners. */
  listening: string;
  /** The status with no agent listening. */
  statusOffline: string;
  /** The mark on a voice line the agent polished (tooltip and label). */
  polished: string;
  /** The undo on a line several utterances were merged into. */
  unmerge: string;
  /** Voice-clip recording (ClipsBadge.tsx): the badge's title while it records. */
  clipsRecording: string;
  /** The badge's button that stops recording. */
  clipsStop: string;
  /** Badge note: the screen wake lock is held while recording. */
  clipsScreenOn: string;
  /** Badge note: no wake lock; recording pauses while the screen is off. */
  clipsScreenMaySleep: string;
  /** Badge note after a gap; `{n}` = minutes. */
  clipsPaused: string;
  /** Badge reminder before an auto-stop; `{n}` = minutes. */
  clipsStopsIn: string;
  /** Button: continue another window's recording session on this page. */
  clipsContinue: string;
  /** Badge note: clips the sink acknowledged; `{n}` = the count. */
  clipsSaved: string;
  /** Badge state while the latest clip did not reach the sink. */
  clipsSaveFailed: string;
  /** Menu item that starts recording voice clips in this window. */
  clipsStart: string;
  /** Menu switch: a tap on clipsStart also sets an auto-stop; `{n}` = minutes. */
  clipsAutoStop: string;
  /** Menu switch: compact mode (compact-view.ts), this device only. */
  /** The chat menu's switch: a tone when a spoken line goes out. */
  cueSend: string;
  /** The chat menu's switch: soft tones when he starts and stops speaking. */
  cueSpeech: string;
  /** The speaker row, on: on a phone every reply is read (voice.ts, the toggle alone decides). */
  readAloud: string;
  /** The speaker row, on, on a computer: replies are read while the input has focus. */
  readAloudTyping: string;
  compactIdle: string;
  /** The menu's collapsed Dev group (DevMenuGroup.tsx), the owner's pages only: its heading. */
  devGroup: string;
  /** The compact line's tooltip and screen-reader hint: a tap shows the whole chat. */
  compactShowAll: string;
  /** The up-arrow over the log (ask-above.ts): its screen-reader label; `{count}` is how many are above. */
  askJump: string;
  /** The round button at the open chat's top corner that makes it fill the whole app (full-screen.ts). */
  fullScreen: string;
  /** The same button in full screen: back to the small chat panel, as it was. */
  fullScreenExit: string;
  /** The six-dot grip at the bar's left end: drag to move the chat, tap to fold or open it, double-tap for the menu. */
  dragGrip: string;
  // The voiceprint panel (VoiceprintPanel.tsx, voiceprint.ts; docs/local-stt.md, "Voiceprint").
  /** Item in the chat's menu (owner only) that opens the voiceprint panel: enrol his voice on this device, or delete the voiceprint. A noun, the feature's name. */
  vpMenu: string;
  /** Heading of the voiceprint panel shown above the chat bar. 'Your' = the person using the app. Noun phrase. */
  vpTitle: string;
  /** Line in the voiceprint panel when no device has enrolled a voiceprint yet. One short sentence. */
  vpNone: string;
  /** One row per enrolled device in the voiceprint panel: {device} is a device name like iphone or android, {n} how many sentences were read for it. Keep both placeholders. */
  vpProgressive: string;
  vpCounts: string;
  vpOn: string;
  vpOffState: string;
  dockResize: string;
  /** Drag overlay label on the bottom-edge drop zone: dropping there fills the screen. Short noun phrase. */
  snapFullscreen: string;
  /** Drag overlay label on the right-edge drop zone: dropping there docks the chat as a right sidebar. Short. */
  snapDockRight: string;
  /** Drag overlay label on the bottom-right corner drop zone: dropping there minimizes the chat. Short verb. */
  snapMinimize: string;
  /** The chat menu's on/off row that docks the chat as a full-height right sidebar (wide screens). */
  dockRight: string;
  vpPrint: string;
  /** Note in the voiceprint panel when Lianki's speech server (the service that turns speech into text and checks the voice) is not reachable; the mic button shows a green dot when it is. 'Lianki's speech server' is the company's own server; never name a person's computer. One sentence. */
  vpOff: string;
  /** Button in the voiceprint panel that starts enrolling the user's voice on the phone or computer in hand (it first shows a consent card; nothing is recorded yet). Imperative verb phrase. */
  vpEnrol: string;
  /** The consent card shown before any enrolment audio is captured: what happens, what is kept (numbers that describe the voice, not audio) and where (on Lianki's speech servers; after a passkey confirmation, an encrypted copy of the numbers in the user's Lianki account, readable only by that account, so it can be restored); that the recordings are kept only if the user turns on the switch below, then on Lianki's speech servers and, when saved to the account, in My Files → Voiceprint, private, so the voiceprint can be computed again later; what it is for; and that all of it can be deleted at any time here. {n} is the number of sentences, {name} the chat partner's name; keep both placeholders. 'Lianki's speech servers' are the company's servers; never name a person's computer. Plain, complete, no marketing. */
  vpConsent: string;
  /** On/off checkbox on the consent card, off by default: when on, the recordings of the enrolment sentences are also kept: on Lianki's speech servers, and in My Files (the user's private file store in their Lianki account) once they save to their account. First person, a statement of what is kept; keep 'My Files' as the app names it in this language. */
  vpKeepAudio: string;
  /** Button on the consent card: the user agrees and enrolment recording starts (the microphone turns on). First person agreement plus imperative verb, short. */
  vpAgree: string;
  /** Button on the voiceprint panel's consent, recording and delete steps that stops without saving or deleting anything. Imperative verb, one word. */
  vpCancel: string;
  /** Instruction above the sentence to read aloud during enrolment; the pause lets the mic know the sentence is over. Imperative, ends with a colon. */
  vpRead: string;
  /** Counter during enrolment: {n} sentences accepted so far out of {total} at most. Keep both placeholders; short. */
  vpProgress: string;
  /** Note during enrolment: the sentence just read had too little speech to use; read the same sentence again, more slowly. Two short sentences. */
  vpShort: string;
  /** Note during enrolment: background noise was too loud for that sentence to be used; try again in a quieter place. Two short sentences. */
  vpNoise: string;
  /** Note during enrolment: the voice in the sentence just read did not match the earlier sentences (maybe someone else spoke); read it again. Two short sentences. */
  vpMismatch: string;
  /** Note during enrolment: the words recognised were not the sentence shown, so the user should read the shown sentence again. Two short sentences. */
  vpText: string;
  /** Note during enrolment: Lianki's speech server (which turns speech into text and builds the voiceprint) did not answer for that sentence; the mic button's green dot shows whether it is connected. Two short sentences; never name a person's computer. */
  vpUnreachable: string;
  /** Button during enrolment that moves on to the next sentence without reading the one shown (too hard to read). Imperative verb, one word. */
  vpSkip: string;
  /** Button during enrolment, enabled once enough sentences are kept: saves the voiceprint on Lianki's speech server and ends enrolment. Imperative verb phrase. */
  vpSave: string;
  /** Status in the voiceprint panel while the voiceprint is being written on Lianki's speech server. Progressive form, ends with an ellipsis. */
  vpSaving: string;
  /** Confirmation in the voiceprint panel after enrolment: the voiceprint was saved on Lianki's speech server. One short sentence. */
  vpSaved: string;
  /** Button in the voiceprint panel that deletes the user's own voiceprint (asks to confirm first). First person 'my'; imperative verb phrase. */
  vpDelete: string;
  /** Confirmation question after tapping Delete my voiceprint: it removes the voiceprint of every enrolled device from Lianki's speech servers and from the user's Lianki account, and does not touch the separately saved voice clips. A question and a reassurance. */
  vpDeleteConfirm: string;
  /** The confirming button under that question: deletes the voiceprint now. Imperative verb, one word. */
  vpDeleteYes: string;
  /** Confirmation in the voiceprint panel after deleting: the voiceprint is gone. One short sentence. */
  vpDeleted: string;
  /** Error line in the voiceprint panel; {error} is a short technical reason in English from Lianki's speech server. Keep {error} inside the parentheses. */
  vpFailed: string;
  /** Button and screen-reader label that closes the voiceprint panel (shown as ✕ or under a finished step). Imperative verb, one word. */
  vpClose: string;
  /** Status line in the voiceprint panel: the 'Only my voice' filter is working: speech that does not match the user's voiceprint is dropped on Lianki's speech server before it is transcribed. 'Only my voice' is the feature's name. One sentence after the name. */
  vpFilterOn: string;
  /** Status line in the voiceprint panel: the 'Only my voice' filter is switched off, so all speech is transcribed as usual. One sentence. */
  vpFilterOff: string;
  /** Status line in the voiceprint panel: the 'Only my voice' filter is switched on but cannot work yet (this phone or computer has no voiceprint, or the check on Lianki's speech server is unavailable), so all speech is transcribed as usual. Two short sentences. */
  vpFilterWaiting: string;
  /** Count in the voiceprint panel: {n} spoken lines were dropped today by the 'Only my voice' filter because the voice did not match; {score} is the last match score, a small decimal like 0.07. Keep both placeholders; short. */
  vpFilterCount: string;
  /** Count in the voiceprint panel, while the filter is off: {n} spoken lines today that the 'Only my voice' filter would have dropped (they were still sent). Keep the placeholder; short. */
  vpFilterWould: string;
  /** Checkbox in the voiceprint panel that pauses the 'Only my voice' filter on the phone or computer in hand only. A short statement. */
  vpFilterPause: string;
  /** Line in the voiceprint panel: how many recordings of the owner's enrolment sentences are kept in My Files → Voiceprint (his private file store). {n} is a number; keep the placeholder and 'My Files'. Short. */
  vpRecHas: string;
  /** Note in the voiceprint panel after saving to the account: {n} recordings of the enrolment sentences were newly put into My Files → Voiceprint (private). Keep the placeholder and 'My Files'; one short sentence. */
  vpRecSaved: string;
  /** Button in the voiceprint panel: computes the voiceprint's numbers again from the recordings kept in My Files (for example after a better voice model arrives), and stores them on Lianki's speech server and in the account; the passkey prompt comes next. First person 'my'; imperative verb phrase. */
  vpRecompute: string;
  /** Status in the voiceprint panel while the voiceprint is being computed again from the recordings in My Files. Progressive form, ends with an ellipsis. */
  vpRecomputing: string;
  /** Confirmation in the voiceprint panel: the voiceprint was computed again from the recordings and saved on Lianki's speech server and in the account; {n} is how many device prints. Keep the placeholder; one short sentence. */
  vpRecomputed: string;
  /** Question in the voiceprint panel right after the voiceprint was deleted: the {n} recordings of the enrolment sentences are still in My Files → Voiceprint; does the user want to delete them too? Nothing is deleted unless they tap the button below. Keep the placeholder and 'My Files'; a statement and a question. */
  vpRecDeleteOffer: string;
  /** Button under that question: deletes the enrolment recordings from My Files → Voiceprint for good. Imperative verb phrase, short. */
  vpRecDeleteYes: string;
  /** Confirmation in the voiceprint panel: the enrolment recordings were deleted from My Files. One short sentence; keep 'My Files'. */
  vpRecDeleted: string;
  /** Button in the voiceprint panel: copies the voiceprint (numbers describing the owner's voice, never a recording) from Lianki's speech server into his own Lianki account, encrypted; the passkey prompt (Face ID / Touch ID) comes next. First person 'my'; imperative verb phrase, short. */
  vpCloudSave: string;
  /** Button in the voiceprint panel: puts the voiceprint saved in the owner's Lianki account back onto Lianki's speech server; the passkey prompt comes next. First person 'my'; imperative verb phrase, short. */
  vpCloudRestore: string;
  /** Status in the voiceprint panel while the voiceprint's numbers are being copied from Lianki's speech server into the owner's account (after the passkey prompt). Progressive form, ends with an ellipsis. */
  vpCloudSaving: string;
  /** Status in the voiceprint panel while the voiceprint from the user's account is being written back onto Lianki's speech server. Progressive form, ends with an ellipsis. */
  vpCloudRestoring: string;
  /** Confirmation in the voiceprint panel: the voiceprint's numbers are now saved, encrypted, in the owner's Lianki account; {n} is how many device prints were saved. Keep the placeholder; one short sentence. */
  vpCloudSaved: string;
  /** Confirmation in the voiceprint panel: the voiceprint from the user's account was written back onto Lianki's speech server; {n} is how many device prints. Keep the placeholder; one short sentence. */
  vpCloudRestored: string;
  /** Line in the voiceprint panel listing which devices' voiceprints are saved in the owner's Lianki account; {devices} is a comma-separated list of device names like 'iphone, android'. Keep the placeholder; short. */
  vpCloudHas: string;
  /** Line in the voiceprint panel when nothing of the voiceprint is saved in the owner's Lianki account yet. One short sentence. */
  vpCloudNone: string;
  /** Error line in the voiceprint panel about the copy in the owner's account (saving, restoring or deleting it); {error} is a short technical reason in English. Keep {error} inside the parentheses; it is not a danger warning, just a failure note. */
  vpCloudFailed: string;
  /** Button in the voiceprint panel: starts a test mode where the user (or someone else) speaks and the panel shows at once whether Lianki's speech servers recognised the voice as the user's. First person 'my'; imperative verb phrase, short. */
  vpTest: string;
  /** First line of the voiceprint test: tells the user to say any sentence; Lianki's speech servers (the company's servers; never name a person's computer) compare it with this device's voiceprint, and nothing is recorded or kept. One or two short sentences. */
  vpTestIntro: string;
  /** Status in the voiceprint test while the microphone is being turned on. Progressive form, ends with an ellipsis. */
  vpTestStarting: string;
  /** Result word in the voiceprint test: the Mac decided the voice is the owner's own. One word or two, like 'Me' / 'It's me'. */
  vpTestMe: string;
  /** Result word in the voiceprint test: the Mac decided the voice is someone else's, not the owner's. Short, two or three words. */
  vpTestOther: string;
  /** Result word in the voiceprint test: the Mac could not decide whose voice it is (too short, too noisy, or the score fell between the two thresholds). Short, two or three words. */
  vpTestUnknown: string;
  /** Line in the voiceprint test when Lianki's speech servers did not answer for a spoken line, so nothing was scored. Never name a person's computer; one short sentence. */
  vpTestNoMac: string;
  /** Detail line under one result of the voiceprint test. {score} is the match score (a decimal like 0.412), {device} the device whose voiceprint it was compared with (like 'iphone'), {model} the voice model name (like 'campp'), {speech} seconds of speech, {snr} the signal-to-noise ratio in decibels. Keep every placeholder and the units 's' and 'dB'; compact, with middle dots. */
  vpTestScore: string;
  /** Line in the voiceprint test showing the thresholds the Mac used for that result: 'me' at a score of {me} or more, 'someone else' below {other}, for {s} seconds of speech and more. Keep the placeholders; the words for 'me' and 'someone else' match the result words. Compact; ends with a full stop. */
  vpTestLines: string;
  /** Line in the voiceprint test after the thresholds: with less than {s} seconds of speech or a signal-to-noise ratio under {snr} dB the result is always 'not sure'. Keep the placeholders and units; the words for 'not sure' match the result word. One short sentence. */
  vpTestGate: string;
  /** Reason after 'Not sure' in the voiceprint test: the line had too little speech to judge. A short phrase, lower case, no full stop. */
  vpTestWhyShort: string;
  /** Reason after 'Not sure' in the voiceprint test: too much background noise to judge. A short phrase, lower case, no full stop. */
  vpTestWhyNoise: string;
  /** Reason after 'Not sure' in the voiceprint test: the score fell between the 'me' threshold and the 'someone else' threshold. A short phrase, lower case, no full stop. */
  vpTestWhyBetween: string;
  /** Reason after 'Not sure' in the voiceprint test: no voiceprint is enrolled to compare with. A short phrase, lower case, no full stop. */
  vpTestWhyNoPrint: string;
  /** Line under a voiceprint test result: the 'Only my voice' filter (it is switched on) stopped this line, so in normal use it would not have been transcribed. Keep the quoted feature name as in the other filter lines; one short sentence. */
  vpTestStopped: string;
  /** Line under a voiceprint test result: the 'Only my voice' filter is off, but it would have stopped this line if it were on. Keep the quoted feature name as in the other filter lines; one short sentence. */
  vpTestWould: string;
  /** Running count in the voiceprint test of how many lines got each result so far: {me} times 'me', {other} times 'someone else', {unknown} times 'not sure'. Keep the placeholders; the result words match the result words; compact, with middle dots. */
  vpTestTally: string;
  /** Prompt in the voiceprint test after the first result: ask the owner to let another person say one sentence too, so he can compare the results. One short sentence, friendly. */
  vpTestOthers: string;
  /** Link in the voiceprint test to the developer switches page where the 'Only my voice' filter is turned on or off. Keep '/dev/flags' as is; short. */
  vpTestFlag: string;
  /** Button that ends the voiceprint test and gives the microphone back to the chat. Imperative or 'done', one word. */
  vpTestDone: string;
  /** Note in the voiceprint panel: the owner approved with his passkey (Face ID / Touch ID) and, until {time} (a clock time like 14:05), further voiceprint changes on this device need no new prompt. Keep {time} and 'Face ID'; one sentence. */
  vpGrant: string;
  /** Button beside that note: ends the approval window now, so the next voiceprint change asks for Face ID again. Short verb phrase. */
  vpGrantEnd: string;
  /** Question in the voiceprint panel right after the voiceprint was deleted: {n} recordings of the enrolment sentences are still kept on Lianki's speech servers; does the user want to delete them too? Nothing is deleted unless they tap the delete button; keeping them is the default. Keep the placeholder; never name a person's computer; a statement and a question. */
  vpMacRecOffer: string;
  /** Button under that question: deletes the enrolment recordings from Lianki's speech servers for good (a passkey prompt may come next). Imperative verb phrase, short; never name a person's computer. */
  vpMacRecYes: string;
  /** Button under that question, the default choice: keeps the enrolment recordings on Lianki's speech servers and closes the question. Short verb phrase. */
  vpMacRecKeep: string;
  /** Confirmation in the voiceprint panel: the enrolment recordings were deleted from Lianki's speech servers. One short sentence; never name a person's computer. */
  vpMacRecDeleted: string;
  /** Note in the voiceprint panel after the user chose to keep the enrolment recordings: they stay on Lianki's speech servers. One short sentence; never name a person's computer. */
  vpMacRecKept: string;
  /** Tooltip and screen-reader label of a tiny check mark after a voice-typed chat line: Lianki's speech server confirmed the line was spoken in his own voice. Short phrase, no full stop. */
  vpVerified: string;
  /** Tooltip and screen-reader name of the small coloured avatar on a voice-typed chat line that was spoken by someone other than the account's owner (a family member or guest near the mic; each such person gets their own stable colour and shape). It names that person without knowing who they are. Short noun phrase, no full stop: "Another voice". */
  /** Sender name of the state tree's automatic reminder lines (with their tree avatar): "State tree reminder". */
  stateTreeName: string;
  vpOtherVoice: string;
  /** Label of the folded one-line button for another person's voice in the chat log: "Another voice · tap to expand". */
  vpOtherVoiceFolded: string;
  /** Tooltip and screen-reader name of the avatar of one voice in the room (cluster-avatar.ts): "Voice {label}", {label} a letter A, B… */
  vpVoiceCluster: string;
  /** Tooltip and screen-reader name of the avatar of a household member's voice (a household voiceprint): "Household voice". */
  vpHouseholdVoice: string;
  /** A small note on an agent line that was not read aloud because the page was in the background. */
  notReadHidden: string;
  // The input's + menu (attach.tsx).
  /** Screen-reader label and tooltip of the + button at the start of the chat input: opens a menu to add something to Lianki or attach something to the message. */
  attachOpen: string;
  /** Section heading in the + menu: actions that add content to Lianki (a link as a card, words from a deck, imports). A short noun or imperative, one word if possible. */
  attachGroupAdd: string;
  /** Section heading in the + menu: things attached to the message being typed (page selection, files, media). A short phrase. */
  attachGroupMessage: string;
  /** Menu item in the + menu: attaches the text the user selected on the page to the next message. Noun phrase, the thing attached. */
  attachSelection: string;
  /** Grey hint under the disabled 'Page selection' item when nothing is selected: the user should first select (highlight) text on the page. One short imperative sentence. */
  attachSelectionNone: string;
  /** Menu item in the + menu: upload a file from the device and attach it to the message. Noun or short verb phrase. */
  attachFile: string;
  /** Menu item in the + menu: upload a photo, a video or a sound recording and attach it to the message. Short noun phrase. */
  attachMedia: string;
  /** Small grey tag on a + menu item that is not available here (no uploads on this page). Two or three words. */
  attachSoon: string;
  /** Screen-reader label of the × on the chip above the input that shows the attached page selection: removes it from the message. Imperative verb phrase. */
  attachRemove: string;
  /** Screen-reader label of the quoted page selection shown above a message in the chat log, and of the chip above the input: it is text quoted from the page. Short noun phrase. */
  attachQuoted: string;
  /** Section heading in the + menu, the last group: things to look at (the state tree). One short word. */
  attachGroupView: string;
  attachClose: string;
  /** Menu item in the + menu's View group: shows or hides the state tree (the progress outline of what is being built). Short noun phrase, the panel's name. */
  attachTree: string;
  /** The pill's Li frame on another site, + menu: puts the text the user selected on that page into the chip above the input (not sent until they press send). Short verb phrase. */
  shareSelection: string;
  /** The pill's Li frame on another site, + menu: puts the page's title and link (no query) into the input (not sent until they press send). Short verb phrase. */
  sharePage: string;
  /** One-line note in the pill's Li frame after Share page: this page has no http(s) address to share. One short sentence. */
  shareNoPage: string;
  /** One-line note above the input in the pill's Li frame on another site: the line just typed could not be sent (it stays in the input). One short sentence, no blame. */
  sendFailed: string;
  // Files attached to a message (files.ts; FileChips.tsx).
  /** Big hint over the chat while files are dragged over it: let go to attach them to the message. Short imperative phrase. */
  attachDrop: string;
  /** Tooltip of a file chip above the input while it is still being uploaded (a progress bar is shown). Progressive form, ends with an ellipsis. */
  attachUploading: string;
  /** Small red note on a file chip above the input: the upload did not work; remove it and try again. Two or three words. */
  attachFailed: string;
  /** Small red note on a file chip above the input: the file is bigger than allowed, so it was not uploaded. Two or three words. */
  attachTooBig: string;
  /** Screen-reader label of the × on a file chip above the input: takes that file off the message (before sending). Imperative verb phrase. */
  attachFileRemove: string;
  /** Menu item in the + menu's View group: opens the list of files sent in the chat (the inbox). One word, a noun. */
  inbox: string;
  /** Menu item in the + menu's View group: opens the page with the account's past chat lines (the history). One word, a noun. */
  chatHistory: string;
  /** Grey line in the inbox list when no file has been sent yet. One short sentence. */
  inboxEmpty: string;
  /** Grey line at the top of the inbox list: how much the user has stored. {size} is like "12 MB", {n} a count of files. Keep both placeholders. */
  inboxUsage: string;
  /** The same line when the user has a storage limit: {size} used of {quota} (both like "12 MB"), {n} files. Keep the three placeholders. */
  inboxUsageQuota: string;
  /** Red line in the inbox list when it could not be loaded. One short sentence. */
  inboxFailed: string;
  /** Small grey tag on a file in the inbox list: the agent has already read and handled it. One word, past participle. */
  inboxProcessed: string;
  /** Button on a file in the inbox list: deletes that one file for good (asks to confirm first). Imperative verb, one word. */
  inboxDelete: string;
  /** The question that replaces a file's row in the inbox list after Delete was tapped: the file is removed for good. Short question. */
  inboxDeleteConfirm: string;
  /** The button next to that question that keeps the file (does not delete it). Imperative verb, one word. */
  inboxKeep: string;
  /** Button and screen-reader label that closes the inbox list. Imperative verb, one word. */
  inboxClose: string;
  /** Part of the one-line progress bar above the chat input, when several tasks the assistant is working on have a time estimate: how many there are. {n} becomes a number; keep it. A short count, no verb; other parts follow after a middle dot. */
  etaTasks: string;
  /** Part of the progress bar above the chat input, and of each task's row in the state tree: how much time is left until the assistant's estimate runs out. {t} becomes a short duration such as '25m' or '1h 5m' (already localized); keep it. Very short, no full stop. */
  etaLeft: string;
  /** Part of the progress bar above the chat input when several tasks have estimates: how soon the next one is due. {t} becomes a short duration such as '5m' (already localized); keep it. Very short, no full stop. */
  etaNext: string;
  /** Shown in the progress bar above the chat input and in a task's row in the state tree instead of the time left, once the assistant's own time estimate for the work has passed (the work may still be going on; the assistant is asked to report). Very short status phrase, no full stop. */
  etaReached: string;
  /** Shown for a few seconds in the progress bar above the chat input and in a task's row in the state tree when that task was finished. One word, a status (past participle or adjective). */
  etaDone: string;
  /** Screen-reader label and tooltip of the progress bar above the chat input (and of the expand button on the task list in the state tree): tapping it opens a full-screen timeline (a Gantt chart) of every task with its own bar and time left. Imperative verb phrase. */
  etaOpen: string;
  /** Screen-reader label and tooltip of the small ▾ button at the end of the progress bar above the chat input: hides the bar, leaving only a small ▸ with a clock, so more of the chat shows. Imperative verb phrase, short. */
  etaHide: string;
  /** Screen-reader label and tooltip of that small ▸ button (with a clock) left where the hidden progress bar above the chat input was: shows the bar again. Imperative verb phrase, short. */
  etaShow: string;
  /** Screen-reader label and tooltip of the × button at the top of the full-screen task timeline (a Gantt chart of the assistant's tasks): closes the timeline and returns to the chat. Imperative verb phrase, very short. */
  etaGanttClose: string;
  /** Screen-reader label of a small two-button switch in the header of the full-screen task timeline (a Gantt chart of the assistant's tasks): it chooses how the time axis is drawn, evenly (linear) or compressed further from now (logarithmic). Short noun phrase, no full stop. */
  etaGanttScale: string;
  /** One of two buttons of a small switch in the header of the full-screen task timeline (a Gantt chart): draws the time axis evenly, each hour the same width. A single short word for 'linear' as on a chart's axis (线性 in Chinese); the button is narrow. */
  etaGanttLinear: string;
  /** The other of the two buttons of that switch in the header of the full-screen task timeline (a Gantt chart): draws the time axis logarithmically, near times wide and far times compressed, so minutes and days fit one screen. A single short word for 'logarithmic' as on a chart's axis, abbreviated if usual (对数 in Chinese, 'Log' in English); the button is narrow. */
  etaGanttLog: string;
  /** Header button and time-axis label on the full-screen task timeline: the present moment; tapping the button centres it. Short time label, not an instruction to act immediately. */
  etaGanttNow: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: work is actively running. Short status phrase, not a command. */
  etaGanttStatusDoing: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: work is awaiting review or automated checks. Short status phrase, not a command. */
  etaGanttStatusReview: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: work is waiting on an external event or queue. Short status phrase, not a command. */
  etaGanttStatusWaiting: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: work cannot continue until the current user acts. Address the user, not an administrator; short status phrase. */
  etaGanttStatusWaitingOwner: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: an obstacle prevents work from continuing. Short status adjective, not a command. */
  etaGanttStatusBlocked: string;
  /** Status label in the full-screen task timeline legend and task-phase tooltip or detail: the task is complete. Short past participle or status adjective, not a command. */
  etaGanttStatusDone: string;
  /** Screen-reader label and tooltip of the gear button in the header of the full-screen timeline (Gantt): toggles the view settings panel. */
  etaGanttSettings: string;
  /** Section heading in the timeline settings panel for completed tasks visibility control. */
  etaGanttHideDone: string;
  /** Button in the timeline settings panel to hide completed tasks. */
  etaGanttHide: string;
  /** Button in the timeline settings panel to show completed tasks. */
  etaGanttShow: string;
  /** A task waiting for the owner (Gantt and list): the red mark's label, and before its reminder time. */
  etaWaitingYou: string;
  /** The full-screen Gantt's one-line legend: the underline is the reported progress, the red line now. */
  etaGanttLegend: string;
  /** A parked task's time: when its reminder goes off, `{t}` a compact time ("9.1H"). */
  etaReminder: string;
  /** The full-screen Gantt's legend, second part: the ETA ticks and the ghost bar of the original plan. */
  etaGanttLegendTicks: string;
  /** A tapped ETA tick's group (`{names}`: task names): ends moved earlier. */
  etaTickEarlier: string;
  /** …ends moved later. */
  etaTickLater: string;
  /** …estimates re-confirmed unchanged. */
  etaTickConfirmed: string;
  /** …a first estimate. */
  etaTickSet: string;
  /** …status changed only. */
  etaTickStatus: string;
  /** The tick note's close button (screen reader, tooltip). */
  etaTickClose: string;
  /** The ETA bar's change ticker (eta-ticker.ts): a new task; {task} its name. */
  etaNewsNew: string;
  /** …a task done. */
  etaNewsDone: string;
  /** …done before its ETA; {t} how long before ("20M"). */
  etaNewsEarly: string;
  /** …its ETA pushed later by {t}. */
  etaNewsLater: string;
  /** …blocked. */
  etaNewsBlocked: string;
  /** …now waiting for the owner. */
  etaNewsWaiting: string;
  /** …its ETA reached, not done. */
  etaNewsLate: string;
  /** The ETA bar at rest: the open task due first, past its ETA; {task} its name, {dur} how long past ("20M"). */
  etaDeadlineLate: string;
  /** …not yet due; {dur} the time left. */
  etaDeadlineLeft: string;
  /** The arrow at the left edge of the timeline for a task whose bar is off-screen, earlier (screen reader, tooltip); {task} is its name. */
  etaGanttToEarlier: string;
  /** The same arrow at the right edge, for a bar off-screen later. */
  etaGanttToLater: string;
  /** Part of the minimized chat's one status line: a task's name followed by the minutes left until the assistant's own time estimate for it runs out, e.g. 'Native swipe 5 min · Box fix 40 min' (two tasks, the nearest and the last). {n} becomes a whole number; keep it. Abbreviate 'minutes' as is usual in the language; no full stop. */
  etaMinutes: string;
  /** Heading above the list of tasks with time estimates at the top of the state tree panel in the chat (each row: task title, a small progress bar, time left). Short noun phrase, no full stop. */
  etaList: string;
  /** Category name of a parent row in the task timeline (Gantt): the chat and voice work. */
  etaGroupChat: string;
  /** Category: the timeline (Gantt) and progress reporting itself. */
  etaGroupGantt: string;
  /** Category: the words (flashcard) page. */
  etaGroupWords: string;
  /** Category: lists and the interface (pages, design, translations). */
  etaGroupUi: string;
  /** Category: importing material and files. */
  etaGroupImport: string;
  /** Category: the account and its settings (profile, preferences, payments). */
  etaGroupAccount: string;
  /** Category: releases and CI (tests, deploys). */
  etaGroupShip: string;
  /** Category: architecture and long-term work (everything else lands here). */
  etaGroupArch: string;
  /** Screen-reader label of the ▸/▾ button on a category row: `{group}` is the category's name. */
  etaGroupToggle: string;
};

export const CHAT_STRINGS_EN: ChatStrings = {
  name: AGENT_NAME_EN,
  chatWith: "Chat with your {name}",
  message: "Message your {name}…",
  offline: "Your {name} is offline — your message waits for it…",
  waiting: "· waiting for your {name}",
  waitingTitle: "Your {name} is offline: this is delivered when it is back",
  you: "you",
  hint: "Type here; it is sent 3 s after you stop.",
  listening: "Your {name} is listening ({n})",
  statusOffline: "Your {name} is offline · messages wait until it is back",
  polished: "Polished by your {name}",
  unmerge: "Split back into the separate messages",
  clipsRecording: "Recording",
  clipsStop: "Stop",
  clipsScreenOn: "Screen kept on",
  clipsScreenMaySleep: "Pauses when the screen sleeps",
  clipsPaused: "Paused {n} min",
  clipsStopsIn: "Stops in {n} min",
  clipsContinue: "Continue recording",
  clipsSaved: "{n} saved",
  clipsSaveFailed: "Saving failed",
  clipsStart: "Record voice clips",
  clipsAutoStop: "Auto-stop after {n} min",
  cueSend: "Sound when a voice message is sent",
  cueSpeech: "Sound when speech starts and ends",
  readAloud: "Replies read aloud",
  readAloudTyping: "Replies read aloud while typing",
  compactIdle: "Only the last message while not typing",
  devGroup: "Dev",
  compactShowAll: "Show the whole chat",
  askJump: "Go to the nearest unanswered question above. Unanswered above: {count}",
  fullScreen: "Full screen",
  fullScreenExit: "Exit full screen",
  dragGrip: "Drag to move. Tap to fold or open; double-click or double-tap for full screen. Right-click or touch and hold for the menu.",
  vpMenu: "Voiceprint",
  vpTitle: "Your voiceprint",
  vpNone: "No voiceprint yet.",
  vpProgressive: "Learn from my voice as I talk",
  vpCounts: "{enrolled} enrolled / {learned} learned",
  vpOn: "On",
  vpOffState: "Off",
  dockResize: "Resize chat sidebar",
  snapFullscreen: "Full screen",
  snapDockRight: "Sidebar",
  snapMinimize: "Minimize",
  dockRight: "Dock right",
  vpPrint: "{device}: {n} sentences",
  vpOff: "Needs Lianki's speech server (the green dot on the mic).",
  vpEnrol: "Enrol this device",
  vpConsent: "Before anything is recorded: you will read {n} short sentences aloud. Lianki's speech servers turn them into a voiceprint (numbers that describe your voice, not a recording) and keep it there. After you confirm with your passkey, a copy of these numbers is also kept in your Lianki account, encrypted and readable only by your account, so it can be restored later. The recordings are kept only if you turn that on below: then on Lianki's speech servers and, when you save to your account, in My Files → Voiceprint, private to you, so the voiceprint can be computed again later. It is used to check that a line spoken to your {name} is your voice. You can delete all of it here at any time.",
  vpKeepAudio: "Also keep the recordings of these sentences (on Lianki's speech servers, and in My Files when I save to my account)",
  vpAgree: "I agree, start",
  vpCancel: "Cancel",
  vpRead: "Read this aloud, then pause:",
  vpProgress: "{n} of {total} kept",
  vpShort: "Too short. Read it again, a little slower.",
  vpNoise: "Too noisy here. Try again somewhere quieter.",
  vpMismatch: "That did not sound like the other sentences. Read it again.",
  vpText: "That was not this sentence. Read it again.",
  vpUnreachable: "Lianki's speech server did not answer. Check the green dot on the mic.",
  vpSkip: "Skip",
  vpSave: "Save voiceprint",
  vpSaving: "Saving…",
  vpSaved: "Voiceprint saved on Lianki's speech server.",
  vpDelete: "Delete my voiceprint",
  vpDeleteConfirm: "Delete your voiceprint for every device, from Lianki's speech servers and from your account? Your saved voice clips are not touched. Recordings are kept: you are asked about them next.",
  vpDeleteYes: "Delete",
  vpDeleted: "Voiceprint deleted.",
  vpFailed: "Voiceprint: something went wrong ({error})",
  vpClose: "Close",
  vpTest: "Test my voiceprint",
  vpTestIntro: "Say any sentence. Lianki's speech servers compare it with this device's voiceprint; nothing is recorded or kept.",
  vpTestStarting: "Turning the mic on…",
  vpTestMe: "Me",
  vpTestOther: "Someone else",
  vpTestUnknown: "Not sure",
  vpTestNoMac: "Lianki's speech servers did not score this line.",
  vpTestScore: "score {score} vs {device} ({model}) · {speech} s of speech · SNR {snr} dB",
  vpTestLines: "Lines used: me at {me} or more, someone else under {other} (from {s} s of speech).",
  vpTestGate: "Under {s} s of speech or {snr} dB SNR: always not sure.",
  vpTestWhyShort: "too little speech",
  vpTestWhyNoise: "too noisy",
  vpTestWhyBetween: "between the two lines",
  vpTestWhyNoPrint: "no voiceprint to compare with",
  vpTestStopped: "“Only my voice” stopped this line.",
  vpTestWould: "“Only my voice” would stop this line when on.",
  vpTestTally: "So far: me {me} · someone else {other} · not sure {unknown}",
  vpTestOthers: "Now let someone else say one sentence, to compare.",
  vpTestFlag: "Switch it in /dev/flags",
  vpTestDone: "Done",
  vpGrant: "Face ID approved: voiceprint changes need no new prompt until {time}.",
  vpGrantEnd: "End now",
  vpMacRecOffer: "{n} recordings of your enrolment are still kept on Lianki's speech servers. Delete them too?",
  vpMacRecYes: "Delete them from the speech servers",
  vpMacRecKeep: "Keep them",
  vpMacRecDeleted: "Recordings deleted from the speech servers.",
  vpMacRecKept: "The recordings stay on the speech servers.",
  vpVerified: "Your voice, verified",
  stateTreeName: "State tree reminder",
  vpOtherVoice: "Another voice",
  vpVoiceCluster: "Voice {label}",
  vpHouseholdVoice: "Household voice",
  vpOtherVoiceFolded: "Another voice · tap to expand",
  vpFilterOn: "Only my voice: on. Speech that does not match is dropped on Lianki's speech server.",
  vpFilterOff: "Only my voice: off. All speech is transcribed as usual.",
  vpFilterWaiting: "Only my voice: needs a voiceprint on this device and the check on Lianki's speech server. Until then all speech is transcribed as usual.",
  vpFilterCount: "Dropped today: {n}. Voice did not match (last score {score}).",
  vpFilterWould: "Would have been dropped today: {n} (still sent).",
  vpFilterPause: "Pause on this device",
  vpRecHas: "Recordings in My Files: {n}.",
  vpRecSaved: "{n} recordings saved to My Files → Voiceprint.",
  vpRecompute: "Re-compute from my recordings",
  vpRecomputing: "Re-computing from your recordings…",
  vpRecomputed: "Re-computed from your recordings ({n}).",
  vpRecDeleteOffer: "Your {n} recordings are still in My Files → Voiceprint. Delete them too?",
  vpRecDeleteYes: "Delete the recordings",
  vpRecDeleted: "Recordings deleted from My Files.",
  vpCloudSave: "Save to my account",
  vpCloudRestore: "Restore from my account",
  vpCloudSaving: "Saving to your account…",
  vpCloudRestoring: "Restoring on Lianki's speech server…",
  vpCloudSaved: "Saved in your account ({n}).",
  vpCloudRestored: "Restored on Lianki's speech server from your account ({n}).",
  vpCloudHas: "In your account: {devices}.",
  vpCloudNone: "Not saved in your account yet.",
  vpCloudFailed: "Your account copy: something went wrong ({error})",
  notReadHidden: "· not read aloud: the page was in the background",
  attachOpen: "Add or attach",
  attachGroupAdd: "Add",
  attachGroupMessage: "Attach to message",
  attachSelection: "Page selection",
  attachSelectionNone: "Select some text on the page first.",
  attachFile: "File",
  attachMedia: "Photo, video or audio",
  attachSoon: "Coming soon",
  attachRemove: "Remove the attached selection",
  attachDrop: "Drop to attach",
  attachUploading: "Uploading…",
  attachFailed: "Upload failed",
  attachTooBig: "Too large",
  attachFileRemove: "Remove this file",
  inbox: "Inbox",
  chatHistory: "History",
  inboxEmpty: "Nothing here yet.",
  inboxUsage: "{size} stored · {n} files",
  inboxUsageQuota: "{size} of {quota} used · {n} files",
  inboxFailed: "Could not load the inbox.",
  inboxProcessed: "Processed",
  inboxDelete: "Delete",
  inboxDeleteConfirm: "Delete for good?",
  inboxKeep: "Keep",
  inboxClose: "Close",
  etaTasks: "{n} tasks",
  etaLeft: "{t} left",
  etaNext: "next in {t}",
  etaReached: "ETA reached",
  etaDone: "done",
  etaOpen: "Show all tasks on a full-screen timeline",
  etaHide: "Hide the task bar",
  etaShow: "Show the task bar",
  etaGanttClose: "Close the timeline",
  etaGanttScale: "Time axis",
  etaGanttLinear: "Linear",
  etaGanttLog: "Log",
  etaGanttNow: "Now",
  etaGanttStatusDoing: "In progress",
  etaGanttStatusReview: "Awaiting checks",
  etaGanttStatusWaiting: "Waiting",
  etaGanttStatusWaitingOwner: "Waiting for you",
  etaGanttStatusBlocked: "Blocked",
  etaGanttStatusDone: "Done",
  etaGanttSettings: "Timeline settings",
  etaGanttHideDone: "Completed tasks",
  etaGanttHide: "Hide",
  etaGanttShow: "Show",
  etaWaitingYou: "Waiting for you",
  etaGanttLegend: "Underline = reported progress · red line = now",
  etaReminder: "reminder in {t}",
  etaGanttLegendTicks: "tick = estimate changed or confirmed · faint grey = original plan",
  etaTickEarlier: "moved up: {names}",
  etaTickLater: "postponed: {names}",
  etaTickConfirmed: "confirmed: {names}",
  etaTickSet: "estimated: {names}",
  etaTickStatus: "status changed: {names}",
  etaTickClose: "Close",
  etaNewsNew: "new: {task}",
  etaNewsDone: "done: {task}",
  etaNewsEarly: "done {t} early: {task}",
  etaNewsLater: "{t} later: {task}",
  etaNewsBlocked: "blocked: {task}",
  etaNewsWaiting: "waiting for you: {task}",
  etaNewsLate: "ETA reached: {task}",
  etaDeadlineLate: "{task} · {dur} over",
  etaDeadlineLeft: "{task} · {dur} left",
  etaGanttToEarlier: "Scroll back to {task}",
  etaGanttToLater: "Scroll ahead to {task}",
  etaList: "Timed tasks",
  etaGroupChat: "Chat & voice",
  etaGroupGantt: "Timeline & progress",
  etaGroupWords: "Words page",
  etaGroupUi: "Lists & interface",
  etaGroupImport: "Import & files",
  etaGroupAccount: "Account & settings",
  etaGroupShip: "Release & CI",
  etaGroupArch: "Architecture & long-term",
  etaGroupToggle: "Tasks in {group}",
  etaMinutes: "{n} min",
  attachQuoted: "Quoted from the page",
  attachGroupView: "View",
  attachClose: "Close the menu",
  attachTree: "State tree",
  shareSelection: "Share selection",
  sharePage: "Share page title and link",
  shareNoPage: "This page has no web link to share.",
  sendFailed: "Your message was not sent. Try again.",
};

/** Most characters of a page selection attached to a line. */
export const MAX_SELECTION = 2000;
/** Most characters of the attached page's title. */
export const MAX_CONTEXT_TITLE = 200;
/** Most characters of its path (or host). */
export const MAX_CONTEXT_PATH = 300;

/**
 * A line's attachment from the page (the + menu's "Page selection",
 * attach.ts): the selected text, the page's path (never its query or
 * fragment) and title, and its host when the chat runs on another site.
 */
export type ChatContext = {
  selection: string;
  path?: string;
  title?: string;
  host?: string;
  location?: SelectionLocation;
};

/** A selection-time snapshot. Offsets are UTF-16 within the selected block
 * (or a field's value); rectangle coordinates are document CSS pixels. */
export type SelectionLocation = {
  kind: "dom" | "field";
  selector?: string;
  heading?: string;
  before?: string;
  after?: string;
  start?: number;
  end?: number;
  rect?: { x: number; y: number; width: number; height: number };
  viewport?: { width: number; height: number; scrollX: number; scrollY: number };
};
export const MAX_SELECTION_NEARBY = 160;

/** Keep only bounded descriptive fields; selectors are never executed here. */
export function cleanSelectionLocation(raw: unknown): SelectionLocation | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const r = raw as Record<string, unknown>;
  if (r.kind !== "dom" && r.kind !== "field") return;
  const out: SelectionLocation = { kind: r.kind };
  const text = (v: unknown, max: number) => typeof v === "string"
    ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, max) : "";
  for (const key of ["selector", "heading", "before", "after"] as const) {
    const value = text(r[key], key === "selector" ? MAX_CONTEXT_PATH : MAX_SELECTION_NEARBY);
    if (value) out[key] = value;
  }
  if (typeof r.start === "number" && typeof r.end === "number" &&
    Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end) &&
    r.start >= 0 && r.end > r.start && r.end <= 10_000_000) {
    out.start = r.start; out.end = r.end;
  }
  const numbers = (value: unknown, keys: string[]) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const v = value as Record<string, unknown>;
    if (keys.some(k => typeof v[k] !== "number" || !Number.isFinite(v[k]) || Math.abs(v[k] as number) > 100_000_000)) return;
    return Object.fromEntries(keys.map(k => [k, Math.round((v[k] as number) * 100) / 100]));
  };
  const rect = numbers(r.rect, ["x", "y", "width", "height"]);
  if (rect && rect.width >= 0 && rect.height >= 0) out.rect = rect as SelectionLocation["rect"];
  const viewport = numbers(r.viewport, ["width", "height", "scrollX", "scrollY"]);
  if (viewport && viewport.width > 0 && viewport.height > 0) out.viewport = viewport as SelectionLocation["viewport"];
  return Object.keys(out).length > 1 ? out : undefined;
}

/**
 * Most characters of a voice line's screen text: the same bound as a page
 * selection (MAX_SELECTION), the other text a line carries from its page.
 */
export const MAX_SCENE_SCREEN = MAX_SELECTION;

/** Where a voice line was spoken (ChatMessage.scene): path (no query), title, screen text. */
export type SttScene = { path?: string; title?: string; screen?: string };

/** An SttScene from the wire, or undefined: known keys only, each bounded. */
export function cleanScene(raw: unknown): SttScene | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) =>
    typeof v === "string"
      ? v
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, max)
      : "";
  const path = text(r.path, MAX_CONTEXT_PATH).split(/[?#]/)[0]!.trim();
  const title = text(r.title, MAX_CONTEXT_TITLE);
  const screen = text(r.screen, MAX_SCENE_SCREEN);
  const out: SttScene = {
    ...(path.startsWith("/") ? { path } : {}),
    ...(title ? { title } : {}),
    ...(screen ? { screen } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** Most files sent with one line. */
export const MAX_ATTACHMENTS = 10;
/** Most characters of an attached file's name. */
export const MAX_ATTACHMENT_NAME = 200;

/**
 * A file sent with a line (ChatMessage.attachments): the host's id for the
 * upload, the file's name (display only), its type and size in bytes.
 */
export type AttachmentRef = { id: string; name: string; type: string; size: number };

/** Control and bidirectional-override characters: never in a shown file name. */
const NAME_JUNK = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A file name for display: no control or bidi characters, no folders, bounded. */
export function cleanFileName(raw: unknown): string {
  const s = typeof raw === "string" ? raw : "";
  const base = s.replace(NAME_JUNK, "").split(/[\\/]/).at(-1)!.trim();
  return base.slice(0, MAX_ATTACHMENT_NAME) || "file";
}

/** AttachmentRefs from the wire, or undefined: known keys only, each checked; at most MAX_ATTACHMENTS. */
export function cleanAttachments(raw: unknown): AttachmentRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: AttachmentRef[] = [];
  for (const a of raw.slice(0, MAX_ATTACHMENTS)) {
    if (!a || typeof a !== "object") continue;
    const r = a as Record<string, unknown>;
    if (typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) continue;
    const type =
      typeof r.type === "string" && /^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,60}$/.test(r.type)
        ? r.type
        : "application/octet-stream";
    const size = typeof r.size === "number" && Number.isSafeInteger(r.size) && r.size >= 0 ? r.size : 0;
    if (out.some((x) => x.id === r.id)) continue;
    out.push({ id: r.id, name: cleanFileName(r.name), type, size });
  }
  return out.length ? out : undefined;
}

/** A ChatContext from the wire, or undefined: known keys only, each bounded; no selection, none. */
export function cleanContext(raw: unknown): ChatContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) =>
    typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, max) : "";
  const selection = text(r.selection, MAX_SELECTION).trim();
  if (!selection) return undefined;
  const path = text(r.path, MAX_CONTEXT_PATH).split(/[?#]/)[0]!.trim();
  const title = text(r.title, MAX_CONTEXT_TITLE).replace(/\s+/g, " ").trim();
  const host = text(r.host, MAX_CONTEXT_PATH).trim().toLowerCase();
  const location = cleanSelectionLocation(r.location);
  return {
    selection,
    ...(path.startsWith("/") ? { path } : {}),
    ...(title ? { title } : {}),
    ...(/^[a-z0-9.-]+(:\d+)?$/.test(host) ? { host } : {}),
    ...(location ? { location } : {}),
  };
}

/** Defaults filled in and `{name}` substituted. */
export function chatStrings(s?: Partial<ChatStrings>): ChatStrings {
  const all = { ...CHAT_STRINGS_EN, ...s };
  const name = all.name || AGENT_NAME_EN;
  const out = { ...all };
  for (const k of Object.keys(out) as (keyof ChatStrings)[]) out[k] = out[k].replaceAll("{name}", name);
  return out;
}

/**
 * The draft after a transcript landed in it, if the whole draft is still
 * dictation (the draft was empty, or is exactly what dictation left there);
 * null once anything typed is in it.
 */
export function dictatedDraft(prev: string, pure: string | null, next: string): string | null {
  return !prev.trim() || prev === pure ? next : null;
}

/**
 * A line's source as it is sent: "stt" when the draft is exactly what the
 * mic left there (sent as heard, or unchanged); undefined when anything was
 * typed or edited in it.
 */
export function draftSource(draft: string, pure: string | null): MessageSource | undefined {
  return pure !== null && draft === pure && !!draft.trim() ? "stt" : undefined;
}

/**
 * A voice line's timestamps (Date.now() on the sending page) and the STT
 * server's own ms, carried on the owner line's envelope so the hub and the
 * listener can see where an utterance spent its time. Every field is
 * optional; `t_sent` is always there on a page that sends one.
 *
 * t_lastVoice   the last frame the VAD scored as speech (Silero only)
 * t_speechEnd   the VAD ended the utterance (after its silence timeout)
 * t_uploadStart the WAV POST to /api/debug/stt began
 * t_sttDone     its transcript came back
 * t_shown       the transcript landed in the input (上屏)
 * t_sent        the line went out on the socket
 * sttServerMs   the route's own transcription time (SttResult.ms)
 * audioMs       the utterance's length
 */
export type VoiceTiming = {
  t_lastVoice?: number;
  t_speechEnd?: number;
  t_uploadStart?: number;
  t_sttDone?: number;
  t_shown?: number;
  t_sent?: number;
  sttServerMs?: number;
  audioMs?: number;
  /** The VAD's start of the first utterance in the line (voice-merge.ts: the gap to the line before). */
  t_speechStart?: number;
  /** The capture hit MAX_UTTERANCE_MS and was cut: it did not end by silence. */
  t_cut?: number;
};
export const VOICE_TIMING_KEYS = [
  "t_lastVoice",
  "t_speechEnd",
  "t_uploadStart",
  "t_sttDone",
  "t_shown",
  "t_sent",
  "sttServerMs",
  "audioMs",
  "t_speechStart",
  "t_cut",
] as const satisfies readonly (keyof VoiceTiming)[];

/**
 * A VoiceTiming from the wire, or undefined: only the known keys, each a
 * finite non-negative number (rounded to whole ms); anything else is dropped.
 */
/**
 * The local STT server's speaker check on a voice line (scripts/local-stt/
 * voiceprint.py; docs/local-stt.md, "Voiceprint"): the cosine `score` of the
 * line against the owner's enrolled voiceprint, and its `decision` from the
 * per-duration bands and the noise gate. "me" = verified as him; "other" = not
 * him; "unknown" = too short, too noisy, between the bands, or no voiceprint;
 * "self" = one of our own TTS voices read aloud and heard back (the Mac's self
 * print, docs/echo-suppression.md layer (c); flag stt.self-voice): an echo,
 * never his words. A line made of several utterances carries the weakest of them
 * (combineSpeaker). Reported by the owner's page, never stamped by the hub:
 * it is the base for voice approvals later, not an approval by itself.
 */
export type SpeakerDecision = "me" | "other" | "unknown" | "self";
export type SpeakerTag = {
  decision: SpeakerDecision;
  /** Cosine to the print, -1..1 (absent when nothing was scored). */
  score?: number;
  /** The embedding model ("campp", later "eres2netv2"). */
  model?: string;
  /** Whose print it was scored against (the device slug, "iphone"). */
  device?: string;
  /** Why "unknown": "short" | "noise" | "between" | "no-print". */
  reason?: string;
  speechS?: number;
  snrDb?: number;
  /**
   * Which voice (docs/voice-mode.md, "Speaker avatars"): "me" on his own,
   * "s1", "s2"… on another voice heard lately (the same voice, the same id,
   * scripts/local-stt/voiceprint.py Voices). Only when a voiceprint is
   * enrolled and the decision is not unknown; the line's avatar reads it.
   */
  voice?: string;
  /**
   * Which voice in the room (docs/voice-mode.md, "Speaker clusters"): "A", "B"…
   * per voice heard today, or "household:<name>" for a household print
   * (scripts/local-stt/voiceprint.py Verifier.cluster); never on his own lines.
   * `clusterScore`: the cosine to that cluster, -1..1. cluster-avatar.ts draws it.
   */
  cluster?: string;
  clusterScore?: number;
  /**
   * Our own playback voices (docs/echo-suppression.md, layer (c)): the cosine to
   * the Mac's self print's best voice, -1..1, on any final scored against one;
   * `selfVoice`, which of our voices ("melo-en", "aura-luna"…), only on "self".
   */
  selfScore?: number;
  selfVoice?: string;
  /**
   * The texts the Mac signed, in order: set only by the hub after it verified
   * the proofs (lib/speaker-proof.ts), never taken from a page (cleanSpeaker
   * drops it). Any decision based on a voice line must use these words, not
   * the line's displayed text.
   */
  signed?: string[];
  /**
   * Who signed the proofs (lib/speaker-proof.ts key ring): "mac" (his Mac),
   * "service" (Lianki's own voiceprint service, docs/voiceprint-service.md),
   * or both joined by "+" on a line made from both. Set only by the hub.
   */
  kid?: string;
  /**
   * How far the tag may be relied on, set only by the hub: "signed" = every
   * proof signed these very words (the check, later approvals); "advisory" =
   * the signer vouched for the voice but not the words, so the line's own
   * decision is "unknown" and the signer's view is kept in `advisory`, for
   * avatars and clusters only. Absent on lines stored before the key ring
   * (all of them signed, `signed` set).
   */
  trust?: SpeakerTrust;
  /** The signer's tag when the trust is "advisory" (never the check, never an approval). */
  advisory?: SpeakerTag;
};
export type SpeakerTrust = "signed" | "advisory";
/**
 * A tag the hub verified over these very words (lib/speaker-proof.ts): trust
 * "signed", or, on a line stored before the key ring, the signed texts. A
 * page can never make one; an advisory tag (its decision "unknown") is not one.
 * The same rule as lib/echo-reports.ts `signedTag`.
 */
export const isSignedSpeaker = (s?: Pick<SpeakerTag, "trust" | "signed">): boolean =>
  !!s && (s.trust === "signed" || (!s.trust && !!s.signed?.length));
/** The line's verified speaker decision, or undefined when its tag is missing or unsigned. */
export const verifiedDecision = (s?: SpeakerTag): SpeakerDecision | undefined =>
  isSignedSpeaker(s) ? s!.decision : undefined;
const SPEAKER_DECISIONS: readonly SpeakerDecision[] = ["me", "other", "unknown", "self"];
/** One of our own voices in the Mac's self print (scripts/local-stt/voiceprint.py SELF_VOICE). */
export const SELF_VOICE_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A voice cluster's label: "A".."ZZZ", or "household:<name>" (cluster-avatar.ts). */
export const CLUSTER_ID = /^([A-Z]{1,3}|household:[a-z0-9]{1,16})$/;
/** A voice id: "me", or "s1".."s999". */
export const VOICE_ID = /^(me|s[1-9]\d{0,2})$/;

/** A SpeakerTag from the wire, or undefined: known keys only, each checked. */
export function cleanSpeaker(raw: unknown): SpeakerTag | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const d = r.decision;
  if (typeof d !== "string" || !SPEAKER_DECISIONS.includes(d as SpeakerDecision)) return undefined;
  const out: SpeakerTag = { decision: d as SpeakerDecision };
  const num = (v: unknown, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined;
  const score = num(r.score, -1, 1);
  if (score !== undefined) out.score = Math.round(score * 1000) / 1000;
  const speech = num(r.speechS, 0, 600);
  if (speech !== undefined) out.speechS = Math.round(speech * 100) / 100;
  const snr = num(r.snrDb, -100, 200);
  if (snr !== undefined) out.snrDb = Math.round(snr * 10) / 10;
  for (const k of ["model", "device", "reason"] as const) {
    const v = r[k];
    if (typeof v === "string" && SLUG.test(v)) out[k] = v;
  }
  if (typeof r.voice === "string" && VOICE_ID.test(r.voice)) out.voice = r.voice;
  if (typeof r.cluster === "string" && CLUSTER_ID.test(r.cluster)) {
    out.cluster = r.cluster;
    const cs = num(r.clusterScore, -1, 1);
    if (cs !== undefined) out.clusterScore = Math.round(cs * 1000) / 1000;
  }
  const ss = num(r.selfScore, -1, 1);
  if (ss !== undefined) out.selfScore = Math.round(ss * 1000) / 1000;
  if (d === "self" && typeof r.selfVoice === "string" && SELF_VOICE_ID.test(r.selfVoice))
    out.selfVoice = r.selfVoice;
  return out;
}

/**
 * One tag for a line made of several utterances: the weakest decision wins
 * (any "other" → other; else any "unknown" → unknown; all "me" → me), with
 * the lowest score. Our own voice (docs/echo-suppression.md, layer (c)): any
 * "self" part with no "me" part makes the line "self" (an echo); next to a
 * "me" part it counts as "unknown", so his words are never folded away. The voice stays only when every tagged utterance names
 * the same one (two voices in one line: none, so no one's avatar is wrong).
 * Undefined when no utterance carried a tag.
 */
export function combineSpeaker(tags: readonly (SpeakerTag | undefined)[]): SpeakerTag | undefined {
  const given = tags.filter((t): t is SpeakerTag => !!t);
  if (!given.length) return undefined;
  const hasMe = given.some((t) => t.decision === "me");
  const ts = hasMe
    ? given.map((t): SpeakerTag => {
        if (t.decision !== "self") return t;
        const { selfVoice: _sv, ...rest } = t;
        return { ...rest, decision: "unknown", reason: "self-mixed" };
      })
    : given;
  const rank: Record<SpeakerDecision, number> = { self: -1, other: 0, unknown: 1, me: 2 };
  const {
    voice: _v,
    cluster: _c,
    clusterScore: _cs,
    ...out
  } = ts.reduce((a, b) => {
    const w = rank[b.decision] < rank[a.decision] ? b : a;
    const scores = [a.score, b.score].filter((s): s is number => s !== undefined);
    return scores.length ? { ...w, score: Math.min(...scores) } : w;
  });
  const voices = new Set(ts.map((t) => t.voice));
  const [voice] = voices;
  const withVoice: SpeakerTag = voices.size === 1 && voice ? { ...out, voice } : out;
  // The cluster too: only when every utterance names the same one (its weakest score).
  const clusters = new Set(ts.map((t) => t.cluster));
  const [cluster] = clusters;
  if (clusters.size !== 1 || !cluster) return withTrust(ts, withVoice);
  const cs = ts.map((t) => t.clusterScore).filter((s): s is number => s !== undefined);
  return withTrust(ts, {
    ...withVoice,
    cluster,
    ...(cs.length ? { clusterScore: Math.min(...cs) } : {}),
  });
}

/**
 * The trust and signer of a combined tag: "advisory" if any part is, "signed"
 * only when every part is (a tag stored before the ring counts as signed when
 * it carries `signed`); the signers joined. Tags without either (all from
 * before the ring) are left exactly as they were.
 */
function withTrust(ts: readonly SpeakerTag[], out: SpeakerTag): SpeakerTag {
  if (!ts.some((t) => t.trust || t.kid)) return out;
  const { trust: _t, kid: _k, ...rest } = out;
  const trusts = ts.map((t) => t.trust ?? (t.signed ? "signed" : undefined));
  const trust: SpeakerTrust | undefined = trusts.includes("advisory")
    ? "advisory"
    : trusts.every((t) => t === "signed")
      ? "signed"
      : undefined;
  const kids = [...new Set(ts.flatMap((t) => (t.kid ? t.kid.split("+") : [])))].sort();
  return { ...rest, ...(trust ? { trust } : {}), ...(kids.length ? { kid: kids.join("+") } : {}) };
}

export function cleanTiming(raw: unknown): VoiceTiming | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: VoiceTiming = {};
  let any = false;
  for (const k of VOICE_TIMING_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e14) continue;
    out[k] = Math.round(v);
    any = true;
  }
  return any ? out : undefined;
}

/**
 * Which recognizer produced a voice line's final text (docs/local-stt.md,
 * "Which engine a line came from"): `route` "local" = one of Lianki's speech
 * servers (the owner's Mac; `engine` from its final's `model`), "cloud" =
 * /api/debug/stt (`engine` = the Workers AI model the route answered with).
 * `fallback`: the local server was asked and failed, so the cloud answered.
 * Set by the page from what actually answered; dev-only in the UI (never
 * shown to friends or normal users); it never carries text.
 */
export type SttRoute = "local" | "cloud";
export type SttTag = {
  route: SttRoute;
  engine?: string;
  fallback?: true;
  /** The repetition guard cut a decoding loop off the text (stt-repeat.ts). */
  repeat?: "trimmed";
};
/** An engine or model id: "sensevoice-small-2024-07-17-int8", "@cf/openai/whisper-large-v3-turbo". */
const STT_ENGINE = /^[@A-Za-z0-9][A-Za-z0-9@._/+:-]{0,79}$/;

/** An SttTag from the wire, or undefined: known keys only, each checked. */
export function cleanStt(raw: unknown): SttTag | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.route !== "local" && r.route !== "cloud") return undefined;
  const out: SttTag = { route: r.route };
  if (typeof r.engine === "string" && STT_ENGINE.test(r.engine)) out.engine = r.engine;
  if (r.fallback === true && r.route === "cloud") out.fallback = true;
  if (r.repeat === "trimmed") out.repeat = "trimmed";
  return out;
}

/**
 * The tag a final gets (MicButton): `model` as the recognizer reported it
 * ("local:<model>" from local-stt.ts, or the cloud route's `model`).
 */
export function sttTagOf(route: SttRoute, model: string | undefined, fallback = false): SttTag {
  const engine = model?.replace(/^local:/, "");
  return cleanStt({ route, engine: engine === "?" ? undefined : engine, fallback }) ?? { route };
}

/**
 * The dev-only tag's words (DebugChat): where it ran, the engine without its
 * vendor prefix ("@cf/openai/"), and the fallback mark. Undefined for a viewer
 * without `dev` (no internals in user UI) or a line without a tag.
 */
export function sttTagText(
  stt: SttTag | undefined,
  dev: boolean,
  l: { latLocal: string; latCloud: string; sttFallback: string },
): string | undefined {
  if (!dev || !stt) return undefined;
  const where = stt.route === "local" ? l.latLocal : l.latCloud;
  const engine = stt.engine?.split("/").at(-1);
  return [where, engine, stt.fallback ? l.sttFallback : undefined].filter(Boolean).join(" · ");
}

/** Authenticated thread replay coverage, including accepted nonvisible versions. */
export type ChatReplayRange = { type: "history"; thread: string; messages: ChatMessage[]; removed: {id:string;seq:number}[]; afterSeq: number; throughSeq: number; headSeq: number; prunedThroughSeq: number; skipped: { from: number; to: number }[] };

/**
 * WebRTC signaling payload relayed between same-account pages for
 * millisecond-level multi-device audio sync (never stored, never touches D1).
 */
export type AudioSyncSignalPayload =
  | { kind: "offer" | "answer"; sdp: string }
  | {
      kind: "candidate";
      candidate: string;
      sdpMid?: string | null;
      sdpMLineIndex?: number | null;
    };

/** One same-account peer page available for WebRTC audio sync. */
export type AudioSyncPeer = { id: string; label: string };

/** Hub reply to `{ type: "audio-sync-peers" }`: the caller's id and its same-account peers. */
export type AudioSyncPeersEvent = {
  type: "audio-sync-peers";
  selfId: string;
  peers: AudioSyncPeer[];
};

/** Relayed WebRTC signal from another page of the same authenticated account. */
export type AudioSyncSignalEvent = {
  type: "audio-sync-signal";
  from: string;
  signal: AudioSyncSignalPayload;
};

const MAX_SDP = 12 * 1024;
const MAX_CANDIDATE = 1024;

/** Validate an incoming WebRTC signaling payload, or return undefined. */
export function cleanAudioSyncSignal(raw: unknown): AudioSyncSignalPayload | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.kind === "offer" || r.kind === "answer") {
    if (typeof r.sdp !== "string" || r.sdp.length === 0 || r.sdp.length > MAX_SDP) return undefined;
    return { kind: r.kind, sdp: r.sdp };
  }
  if (r.kind === "candidate") {
    if (typeof r.candidate !== "string" || r.candidate.length > MAX_CANDIDATE) return undefined;
    const sdpMid =
      r.sdpMid === null
        ? null
        : typeof r.sdpMid === "string" && r.sdpMid.length <= 64
          ? r.sdpMid
          : undefined;
    const sdpMLineIndex =
      r.sdpMLineIndex === null
        ? null
        : typeof r.sdpMLineIndex === "number" &&
            Number.isInteger(r.sdpMLineIndex) &&
            r.sdpMLineIndex >= 0 &&
            r.sdpMLineIndex < 64
          ? r.sdpMLineIndex
          : undefined;
    return {
      kind: "candidate",
      candidate: r.candidate,
      ...(sdpMid !== undefined ? { sdpMid } : {}),
      ...(sdpMLineIndex !== undefined ? { sdpMLineIndex } : {}),
    };
  }
  return undefined;
}
