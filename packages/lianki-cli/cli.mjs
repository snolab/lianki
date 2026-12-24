// lianki CLI: commands, output and exit codes. The bin (lianki.mjs) calls run().
//
// Made for agents first (README.md, "For agents"):
//   - `lianki --help` is a short list; details live in `lianki <cmd> --help`.
//   - `--json` on every command: one envelope on stdout, schema `v: 1`.
//   - Errors go to stderr (as JSON with --json), with stable exit codes:
//     0 ok · 1 usage · 2 auth · 3 not found · 4 network/server · 5 refused.
//   - Never prompts when stdin is not a TTY: it fails and names the command
//     to run instead (`--yes`, `--token -`, LIANKI_TOKEN).
//   - The token is never printed, in any mode.

import yargs from "yargs";
import { readPublishInput } from "./app-publish.mjs";
import { CliError, EXIT, LOGIN_HINT, PREF_KEYS, SCOPE_HINT, call, callBytes, nextHlc } from "./api.mjs";
export { nextHlc };
import { DEVICE_RE, randomId, s256, TOKEN_RE } from "./auth.mjs";
import { createChatBridge, filterDecision, ayDeliver, bridgeConfig } from "./chat-bridge.mjs";
import { createInterface } from "node:readline";
import { createChatReceiver, turnConfig } from "./chat-receiver.mjs";
import { readAckBody, readWindow, readCoverage } from "./chat-seq.mjs";
import { applyGrantPolish } from "./chat-polish.mjs";
import { createFriendInbox, INBOX_DEFAULTS } from "./chat-inbox.mjs";
import {
  HISTORY_LIMIT_DEFAULT,
  PROGRESS_KINDS,
  PROGRESS_PATH,
  PROGRESS_STATUSES,
  STATS_SINCE_DEFAULT,
  ackBody,
  batchBody,
  batchLines,
  entryLine,
  formatHistory,
  formatStats,
  reportBody,
  sinceMs,
  statsOf,
} from "./progress.mjs";
import {
  RECORDINGS_PATH,
  RECORDING_LIST_DEFAULT,
  RECORDING_LIST_MAX,
  RECORDING_MAX_BYTES,
  clipSummary,
  recordingsListQuery,
  validateRecordingId,
} from "./recordings.mjs";
import { join } from "node:path";
import { readFile } from "node:fs/promises";

export { CliError, EXIT, PREF_KEYS, call, callBytes };

export const SCHEMA_VERSION = 1;
export const DEFAULT_URL = "https://lianki.com";


const RATINGS = { again: 1, hard: 2, good: 3, easy: 4, 1: 1, 2: 2, 3: 3, 4: 4 };
const RATING_NAME = { 1: "again", 2: "hard", 3: "good", 4: "easy" };

const usage = (msg, hint) => new CliError("usage", EXIT.usage, msg, hint);

// ── Context: where, who, how to print ─────────────────────────────────────

export function context(argv, deps) {
  const base = String(
    argv.api || deps.env.LIANKI_URL || deps.env.LIANKI_API || DEFAULT_URL,
  ).replace(/\/+$/, "");
  let site;
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname))
      throw new Error("not https");
    site = u.host;
  } catch {
    throw usage(`--api must be an https:// address (got "${base}")`);
  }
  return { argv, deps, base, site, json: Boolean(argv.json) };
}

/** The token to use, and where it came from. Never printed. */
export async function currentToken(c) {
  const { argv, deps } = c;
  const given = typeof argv.token === "string" ? argv.token.trim() : "";
  if (given) {
    if (given === "-") return { token: await stdinToken(deps), from: "stdin" };
    if (!TOKEN_RE.test(given)) throw usage("--token is not a Lianki API token (lk_ + 64 hex)");
    return { token: given, from: "flag" };
  }
  const env = deps.env.LIANKI_TOKEN?.trim();
  if (env) {
    if (!TOKEN_RE.test(env))
      throw new CliError("auth_invalid", EXIT.auth, "LIANKI_TOKEN is set but is not an lk_ token");
    return { token: env, from: "env" };
  }
  const meta = deps.config.read().sites[c.site];
  if (meta) {
    const token = await deps.store.get(c.site, meta);
    if (token) return { token, from: meta.storage, meta };
  }
  const legacy = deps.config.legacyToken?.(c.site);
  if (legacy) return { token: legacy, from: "legacy-file" };
  return { token: null, from: "none" };
}

async function needToken(c) {
  const t = await currentToken(c);
  if (!t.token)
    throw new CliError("auth_required", EXIT.auth, `not signed in to ${c.site}`, LOGIN_HINT);
  return t.token;
}

async function stdinToken(deps) {
  if (deps.stdinIsTTY)
    throw usage("--token - reads the token from stdin; pipe it in", "printf %s \"$TOKEN\" | lianki auth login --token -");
  const t = (await deps.readStdin()).trim();
  if (!TOKEN_RE.test(t)) throw usage("stdin is not a Lianki API token (lk_ + 64 hex)");
  return t;
}

// ── HTTP ──────────────────────────────────────────────────────────────────


// ── Output ────────────────────────────────────────────────────────────────

function emit(c, command, data, human) {
  if (c.json) c.deps.out(JSON.stringify({ v: SCHEMA_VERSION, ok: true, command, data }));
  else c.deps.out(human(data));
}

const cardLine = (x) => `${x.url}${x.title ? `  ${x.title}` : ""}`;
const nextOf = (d) => (d?.nextUrl ? { url: d.nextUrl, title: d.nextTitle ?? null } : null);

// ── Commands ──────────────────────────────────────────────────────────────

async function cmdWhoami(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, { path: "/api/my/identity" });
  emit(c, "whoami", data, (d) =>
    `${d.name || "(untitled)"}  ${d.account}  [${(d.scopes ?? []).join(", ")}]`,
  );
}

async function cmdSetName(c) {
  const token = await needToken(c);
  const name = String(c.argv.name ?? "").trim();
  if (!name) throw usage("name is required", 'lianki set-name "My Agent"');
  const { data } = await call(c, token, {
    method: "POST",
    path: "/api/my/identity",
    body: { name },
  });
  emit(c, "set-name", data, (d) => `named ${d.name}`);
}

async function cmdAdd(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, {
    method: "POST",
    path: "/api/fsrs/add",
    body: { url: c.argv.url, ...(c.argv.title ? { title: c.argv.title } : {}) },
  });
  const out = {
    url: data.url ?? c.argv.url,
    title: data.title ?? null,
    due: data.card?.due ?? null,
    options: (data.options ?? []).map((o) => ({
      rating: RATING_NAME[o.rating] ?? String(o.rating),
      interval: o.due,
    })),
  };
  emit(c, "add", out, (d) => `added ${cardLine(d)}`);
}

async function cmdDue(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, {
    path: "/api/fsrs/due",
    query: { limit: c.argv.limit, excludeDomains: c.argv["exclude-domains"] },
  });
  const cards = (data.cards ?? []).map((x) => ({
    url: x.url,
    title: x.title ?? null,
    due: x.card?.due ?? null,
    state: x.card?.state ?? null,
    reps: x.card?.reps ?? null,
    lapses: x.card?.lapses ?? null,
  }));
  emit(c, "due", { cards }, (d) =>
    d.cards.length ? d.cards.map(cardLine).join("\n") : "nothing due",
  );
}

async function cmdNext(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, {
    path: "/api/fsrs/next-url",
    query: { excludeUrl: c.argv["exclude-url"], excludeDomains: c.argv["exclude-domains"] },
  });
  const card = data.url ? { url: data.url, title: data.title ?? null } : null;
  emit(c, "next", { card }, (d) => (d.card ? cardLine(d.card) : "nothing due"));
}

async function cmdGet(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, { path: "/api/fsrs/get", query: { url: c.argv.url } });
  emit(c, "get", { url: data.url, title: data.title ?? null }, cardLine);
}

async function cmdReview(c) {
  const rating = RATINGS[String(c.argv.rating).toLowerCase()];
  if (!rating) throw usage(`rating must be again, hard, good or easy (or 1–4)`);
  const token = await needToken(c);
  const { data } = await call(c, token, {
    method: "POST",
    path: `/api/fsrs/review/${rating}`,
    query: { url: c.argv.url },
  });
  const out = {
    url: c.argv.url,
    rating: RATING_NAME[rating],
    interval: data.due ?? null,
    due: data.card?.due ?? null,
    next: nextOf(data),
  };
  emit(c, "review", out, (d) =>
    [`${d.rating}: next review in ${d.interval}`, d.next ? `next: ${cardLine(d.next)}` : "nothing else due"].join("\n"),
  );
}

async function confirm(c, question, rerun) {
  if (c.argv.yes) return;
  if (!c.deps.stdinIsTTY || c.json)
    throw usage(`${question} needs confirmation; add --yes`, rerun);
  const answer = (await c.deps.ask(`${question} [y/N] `)).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") throw usage("cancelled", rerun);
}

async function cmdDelete(c) {
  await confirm(c, `delete ${c.argv.url}?`, `lianki delete ${JSON.stringify(c.argv.url)} --yes`);
  const token = await needToken(c);
  const { data } = await call(c, token, { path: "/api/fsrs/delete", query: { url: c.argv.url } });
  emit(c, "delete", { url: c.argv.url, deleted: true, next: nextOf(data) }, (d) => `deleted ${d.url}`);
}

async function cmdMove(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, {
    method: "PATCH",
    path: "/api/fsrs/update-url",
    body: { oldUrl: c.argv.from, newUrl: c.argv.to },
  });
  if (!data.ok) throw new CliError("not_found", EXIT.notFound, `no card at ${c.argv.from}`);
  emit(c, "move", { from: c.argv.from, to: c.argv.to, moved: true }, (d) => `moved ${d.from} → ${d.to}`);
}

async function cmdStats(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, { path: "/api/fsrs/stats" });
  emit(c, "stats", { cards: data.notes ?? 0, due: data.due ?? 0 }, (d) => `${d.cards} cards, ${d.due} due`);
}

// ── auth ──────────────────────────────────────────────────────────────────

async function whoIs(c, token) {
  const { data } = await call(c, token, { path: "/api/prefs" });
  return typeof data.user === "string" ? data.user : null;
}

async function saveLogin(c, token, info) {
  const { deps, site } = c;
  const storage = await deps.store.set(site, token);
  const cfg = deps.config.read();
  cfg.sites[site] = { storage, ...info, ...(storage === "file" ? { token } : {}) };
  deps.config.write(cfg);
  return storage;
}

const storedIn = (c, storage) =>
  storage === "keychain" ? "the macOS Keychain" : `${c.deps.config.path} (mode 0600)`;

async function cmdLogin(c) {
  const { argv, deps } = c;
  const given = typeof argv.token === "string" ? argv.token.trim() : deps.env.LIANKI_TOKEN?.trim();
  if (given) {
    const token = given === "-" ? await stdinToken(deps) : given;
    if (!TOKEN_RE.test(token)) throw usage("that is not a Lianki API token (lk_ + 64 hex)");
    const user = await whoIs(c, token);
    const storage = await saveLogin(c, token, { user });
    return emit(c, "auth login", { site: c.site, user, storage }, () =>
      `signed in to ${c.site}; token stored in ${storedIn(c, storage)}`,
    );
  }
  if (!deps.stdinIsTTY && !argv.browser)
    throw usage(
      "browser sign-in needs a person at this machine; stdin is not a terminal",
      "set LIANKI_TOKEN=lk_…, or: printf %s \"$TOKEN\" | lianki auth login --token -   (or add --browser to open it anyway)",
    );

  const verifier = randomId(48);
  const state = randomId(24);
  const l = await deps.listen(state, deps.timeoutMs);
  const url = new URL("/cli-login", c.base + "/");
  url.searchParams.set("redirect_uri", l.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", s256(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("host", deps.hostname);
  deps.err(`Opening ${url.origin}/cli-login — approve there to sign in.`);
  deps.err(`If no browser opens, visit:\n  ${url}`);
  if (argv.open !== false) deps.openUrl(url.toString());

  const cb = await l.done;
  if (!cb.ok) throw new CliError("auth_failed", EXIT.auth, `sign-in ${cb.error}`, "lianki auth login");
  const { data } = await call(c, null, {
    method: "POST",
    path: "/api/cli-login/token",
    body: { code: cb.code, code_verifier: verifier, redirect_uri: l.redirectUri },
  });
  if (typeof data.token !== "string" || !TOKEN_RE.test(data.token))
    throw new CliError("server", EXIT.server, "the sign-in exchange returned no token");
  const info = { email: data.email, name: data.name, tokenId: data.id };
  const storage = await saveLogin(c, data.token, info);
  emit(c, "auth login", { site: c.site, email: data.email ?? null, tokenName: data.name ?? null, storage }, (d) =>
    `signed in to ${d.site} as ${d.email} — token "${d.tokenName}" stored in ${storedIn(c, storage)}`,
  );
}

async function cmdStatus(c) {
  const t = await currentToken(c);
  if (!t.token) {
    const d = { site: c.site, signedIn: false, source: null, account: null };
    if (c.json) c.deps.out(JSON.stringify({ v: SCHEMA_VERSION, ok: true, command: "auth status", data: d }));
    throw new CliError("auth_required", EXIT.auth, `not signed in to ${c.site}`, LOGIN_HINT);
  }
  const user = await whoIs(c, t.token);
  emit(
    c,
    "auth status",
    { site: c.site, signedIn: true, source: t.from, account: t.meta?.email ?? user, tokenName: t.meta?.name ?? null },
    (d) => `signed in to ${d.site} as ${d.account} (token from ${d.source})`,
  );
}

// ── Child tokens: a lane's own subagents (lib/api-token-child.ts) ─────────

const CHILD_PATH = "/api/token/child";

/** "2h", "90m" or "90" (minutes) → minutes; anything else is a usage error. */
export function ttlMinutes(raw) {
  const m = /^(\d{1,5})\s*(m|min|h)?$/i.exec(String(raw).trim());
  if (!m) throw usage("--ttl takes minutes or hours: 90m, 2h", "lianki token child create --name 子1 --ttl 2h");
  const n = Number(m[1]) * (m[2]?.toLowerCase() === "h" ? 60 : 1);
  if (!Number.isSafeInteger(n) || n <= 0) throw usage("--ttl must be positive");
  return n;
}

async function cmdTokenChildCreate(c) {
  const token = await needToken(c);
  const name = String(c.argv.name ?? "").trim();
  if (!name) throw usage("create needs --name", "lianki token child create --name 子1");
  const scopes =
    c.argv.scopes === undefined
      ? undefined
      : String(c.argv.scopes)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  const ttl = c.argv.ttl === undefined ? undefined : ttlMinutes(c.argv.ttl);
  const { data } = await call(c, token, {
    method: "POST",
    path: CHILD_PATH,
    body: { name, ...(scopes ? { scopes } : {}), ...(ttl ? { ttlMinutes: ttl } : {}) },
  });
  // The secret alone on stdout (CHILD=$(lianki token child create …)); what it is on stderr.
  if (!c.json) c.deps.err(`${data.name}  [${(data.scopes ?? []).join(" ")}]  until ${data.expiresAt}`);
  emit(c, "token child create", data, (d) => d.token);
}

async function cmdTokenChildList(c) {
  const token = await needToken(c);
  const { data } = await call(c, token, { method: "GET", path: CHILD_PATH });
  emit(c, "token child list", data, (d) =>
    (d.children ?? []).length
      ? d.children
          .map((x) => `${x.id.slice(0, 16)}  ${x.name}  [${x.scopes.join(" ")}]  until ${x.expiresAt}`)
          .join("\n")
      : "no child tokens",
  );
}

async function cmdTokenChildRevoke(c) {
  const token = await needToken(c);
  const id = String(c.argv.id ?? "").trim();
  let full = id;
  if (!/^[0-9a-f]{64}$/.test(id)) {
    // A prefix (as `list` prints it): resolved against this token's own children only.
    if (!/^[0-9a-f]{6,63}$/.test(id)) throw usage("revoke takes a child's id (or the start of it, from list)");
    const { data } = await call(c, token, { method: "GET", path: CHILD_PATH });
    const hits = (data.children ?? []).filter((x) => x.id.startsWith(id));
    if (hits.length !== 1)
      throw new CliError("not_found", EXIT.notFound, hits.length ? "that id is ambiguous" : "no such child token");
    full = hits[0].id;
  }
  await call(c, token, { method: "DELETE", path: CHILD_PATH, body: { id: full } });
  emit(c, "token child revoke", { id: full, revoked: true }, () => "revoked");
}

async function cmdLogout(c) {
  const { argv, deps, site } = c;
  const cfg = deps.config.read();
  const meta = cfg.sites[site];
  // `--token` names the token to revoke. LIANKI_TOKEN alone is not revoked:
  // it may be shared with other scripts, so that takes an explicit --token.
  const given = typeof argv.token === "string" && argv.token.trim() ? (await currentToken(c)).token : null;
  const legacy = deps.config.legacyToken?.(site) ?? null;
  const token = given ?? (meta ? await deps.store.get(site, meta) : legacy);
  if (!given && !meta && !token) {
    if (deps.env.LIANKI_TOKEN)
      throw usage(
        "nothing is stored; LIANKI_TOKEN is set and is not revoked by logout",
        'lianki auth logout --token "$LIANKI_TOKEN"   (revokes it), or unset LIANKI_TOKEN',
      );
    return emit(c, "auth logout", { site, revoked: false, forgotten: false }, () => "not signed in");
  }
  let revoked = false;
  if (token) {
    try {
      await call(c, token, { method: "DELETE", path: "/api/cli-login/token" });
      revoked = true;
    } catch (e) {
      revoked = e instanceof CliError && (e.code === "not_found" || e.code === "auth_refused");
    }
  }
  const storedHere = meta && (!given || token === (await deps.store.get(site, meta)));
  if (storedHere) {
    await deps.store.delete(site);
    delete cfg.sites[site];
    deps.config.write(cfg);
  }
  const legacyDropped = Boolean(legacy && (!given || given === legacy) && deps.config.dropLegacy?.());
  emit(c, "auth logout", { site, revoked, forgotten: Boolean(storedHere || legacyDropped) }, (d) =>
    d.revoked
      ? "signed out: the token is revoked and forgotten"
      : "signed out here, but the server could not revoke the token — delete it in lianki.com/my/preferences → API Tokens",
  );
  if (!revoked) return EXIT.server;
}

// ── settings ──────────────────────────────────────────────────────────────

function checkKey(key) {
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(key))
    throw usage(`"${key}" is not a setting name`, "lianki settings list   (shows every key)");
}

async function readPrefs(c, token) {
  const { data } = await call(c, token, { path: "/api/prefs" });
  return data.prefs && typeof data.prefs === "object" ? data.prefs : {};
}

/** A command-line value: JSON when it parses (true, 1.25, ["/words"]), else the bare word. */
export function parseValue(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function deviceId(c) {
  const cfg = c.deps.config.read();
  if (cfg.deviceId && DEVICE_RE.test(cfg.deviceId)) return cfg.deviceId;
  cfg.deviceId = `cli${randomId(12).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16).padEnd(8, "0")}`;
  c.deps.config.write(cfg);
  return cfg.deviceId;
}


async function cmdSettingsList(c) {
  const token = await needToken(c);
  const prefs = await readPrefs(c, token);
  const keys = [...new Set([...PREF_KEYS, ...Object.keys(prefs)])];
  const settings = Object.fromEntries(keys.map((k) => [k, k in prefs ? prefs[k].value : null]));
  emit(c, "settings list", { settings }, (d) =>
    Object.entries(d.settings).map(([k, v]) => `${k} = ${v === null ? "(not set)" : JSON.stringify(v)}`).join("\n"),
  );
}

async function cmdSettingsGet(c) {
  checkKey(c.argv.key);
  const token = await needToken(c);
  const prefs = await readPrefs(c, token);
  if (!(c.argv.key in prefs) && !PREF_KEYS.includes(c.argv.key))
    throw new CliError("not_found", EXIT.notFound, `no setting "${c.argv.key}"`, "lianki settings list");
  const value = c.argv.key in prefs ? prefs[c.argv.key].value : null;
  emit(c, "settings get", { key: c.argv.key, value }, (d) => (d.value === null ? "(not set)" : JSON.stringify(d.value)));
}

async function cmdSettingsSet(c) {
  checkKey(c.argv.key);
  const value = parseValue(String(c.argv.value));
  const token = await needToken(c);
  const prefs = await readPrefs(c, token);
  const op = { key: c.argv.key, value, hlc: nextHlc(prefs[c.argv.key]?.hlc, deviceId(c), c.deps.now()) };
  const { data } = await call(c, token, { method: "PATCH", path: "/api/prefs", body: { ops: [op] } });
  if (Array.isArray(data.rejected) && data.rejected.includes(c.argv.key))
    throw new CliError("refused", EXIT.refused, `${JSON.stringify(value)} is not a valid value for ${c.argv.key}`);
  const won = data.prefs?.[c.argv.key]?.value ?? value;
  emit(c, "settings set", { key: c.argv.key, value: won }, (d) => `${d.key} = ${JSON.stringify(d.value)}`);
}

// ── chat ──────────────────────────────────────────────────────────────────
//
// Your own chat thread only (your Learning Partner's; the owner's thread for
// the owner), with a token that has the chat permissions (lianki.com/my/preferences
// → API tokens). Lines carry the token's name as 【name】. No eval, no pairing:
// the server has nothing of the kind for a token. Only your tap on lianki.com
// answers an ask card.

export const CHAT_PATH = "/api/version/chat";
const DEFAULT_WAIT = "10m";

/** "90s", "10m", "2h", or a number of seconds → ms; null when it is none of those. */
export function parseDuration(raw) {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(String(raw).trim());
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "h" ? 3_600_000 : m[2] === "m" ? 60_000 : 1000);
  return n > 0 && n <= 7 * 24 * 3_600_000 ? n : null;
}

/** The ask as the server takes it: one question (--q, --opt…; --recommend n marks option n). */
export function askBody(argv) {
  const q = typeof argv.q === "string" ? argv.q.trim() : "";
  if (!q) throw usage("ask needs --q \"the question\"", 'lianki chat ask --q "Ship it?" --opt Yes --opt No');
  const opts = (Array.isArray(argv.opt) ? argv.opt : argv.opt === undefined ? [] : [argv.opt]).map(String);
  if (opts.length < 1 || opts.length > 8) throw usage("ask needs 1–8 --opt");
  const rec = argv.recommend === undefined ? 0 : Number(argv.recommend);
  if (!Number.isInteger(rec) || rec < 0 || rec > opts.length) throw usage(`--recommend must be 1–${opts.length}`);
  return {
    question: q,
    options: opts.map((label, i) => ({ label, ...(rec === i + 1 ? { recommended: true } : {}) })),
    ...(argv.multi ? { multi: true } : {}),
  };
}

const wsUrl = (c) => {
  const u = new URL(CHAT_PATH, c.base + "/");
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.toString();
};

/**
 * A resident listener's keepalive: it sends "ping" every CHAT_PING_MS (the hub's
 * auto-response answers "pong" without waking it), and a socket that heard
 * nothing back by the next tick (10–20 s of silence) is dead: a connection that dropped without a close
 * reaching this end (the hub saw it close, so its lane turns reader after
 * lanes.modeGraceSec, 30 s). It fails as a network error (exit 4), and
 * lane-listen reconnects inside the grace, saying `mode: "listener"` again.
 * LIANKI_CHAT_PING_MS overrides it; 0 turns it off.
 */
export const CHAT_PING_MS = 10_000;
const pingMs = (env = {}) => {
  const v = Number(env.LIANKI_CHAT_PING_MS);
  return env.LIANKI_CHAT_PING_MS !== undefined && Number.isFinite(v) && v >= 0 ? v : CHAT_PING_MS;
};

/**
 * One chat socket: authenticated with the token in its first message (never
 * the URL). `onEvent` gets each event; resolves when it returns true, or
 * rejects on a refusal, a close, the timeout, or (a listener) a socket gone
 * silent past its keepalive.
 */
function chatSocket(c, token, { history = 0, mode, scope, onReady, onEvent, timeoutMs }) {
  const WS = c.deps.WebSocket ?? globalThis.WebSocket;
  if (!WS)
    throw new CliError("usage", EXIT.usage, "this needs a WebSocket: Node.js 22 or newer, or Bun", "bunx lianki …");
  return new Promise((resolve, reject) => {
    let done = false;
    let ws;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(beat);
      try {
        ws.close(1000);
      } catch {}
      if (err) reject(err);
      else resolve(value);
    };
    const timer = timeoutMs ? setTimeout(() => finish(new CliError("timeout", EXIT.server, "timed out waiting")), timeoutMs) : null;
    // The keepalive: a tick whose last ping heard nothing back (no pong, no event) ends it.
    const every = mode === "listener" ? pingMs(c.deps.env) : 0;
    let unanswered = false;
    const beat = every
      ? setInterval(() => {
          if (unanswered)
            return finish(new CliError("network", EXIT.server, `the chat socket went silent (no answer to a ping in ${every / 1000} s)`));
          unanswered = true;
          try {
            ws.send("ping");
          } catch {}
        }, every)
      : null;
    try {
      ws = new WS(wsUrl(c));
    } catch (e) {
      return finish(new CliError("network", EXIT.server, `cannot reach ${c.site}: ${e?.message ?? e}`));
    }
    // mode: "listener" (resident: hears every line live) or "reader" (a wait, the lanes
    // manager): the lane's mode in the hub's lane registry; an older hub ignores it.
    // scope "all": a listener whose agent is handed every line, not only the owner's.
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token, ...(history ? { history } : {}), ...(mode ? { mode } : {}), ...(scope ? { scope } : {}) }));
    ws.onmessage = async (ev) => {
      unanswered = false;
      if (ev.data === "pong") return;
      let m;
      try {
        m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (m.type === "ready") {
        try {
          if (onReady) await onReady(ws, m);
        } catch (e) {
          return finish(e);
        }
      }
      if (m.type === "error" && !m.retryAfterMs && /^(unknown|expired|scope|blocked)$/.test(m.error))
        return finish(
          new CliError("auth_refused", EXIT.auth, `${c.site} refused the token (${m.error})`, m.error === "scope" ? SCOPE_HINT : LOGIN_HINT),
        );
      if (m.type === "error" && m.error === "rate")
        return finish(new CliError("refused", EXIT.refused, `${c.site} refused it: rate limit for this token`));
      if (m.type === "revoked" || m.type === "expired")
        return finish(new CliError("auth_refused", EXIT.auth, `the token was ${m.type === "revoked" ? "revoked" : "expired"}`, LOGIN_HINT));
      try {
        if (onEvent && (await onEvent(m))) finish(null, m);
      } catch (e) {
        finish(e);
      }
    };
    ws.onerror = () => {};
    ws.onclose = (ev) =>
      finish(
        ev?.code === 4401
          ? new CliError("auth_refused", EXIT.auth, `${c.site} refused the token${ev.reason ? ` (${ev.reason})` : ""}`, LOGIN_HINT)
          : new CliError("network", EXIT.server, `the chat socket closed (${ev?.code ?? "?"}${ev?.reason ? ` ${ev.reason}` : ""})`),
      );
  });
}

async function cmdAppPublish(c) {
  const token = await needToken(c);
  let body;
  try {
    body = await readPublishInput(c.argv.manifest, c.argv.html);
  } catch (e) {
    throw usage(`Cannot read publish input: ${e.message}`);
  }
  const { data } = await call(c, token, { method: "POST", path: "/api/my/mini-apps", body });
  emit(c, "app publish", data, (d) => `published ${d.url}`);
}

/**
 * `say --play <src> [--title …] [--kind file|stream]`: audio the user's phone
 * may play on this line. Only its shape is checked here (https:// or
 * file:<id>); lianki.com checks the rest and never fetches it.
 */
export function playOf(argv) {
  if (argv.play === undefined) return undefined;
  const src = String(argv.play ?? "").trim();
  if (!/^(https:\/\/\S+|file:[0-9a-f]{20})$/.test(src))
    throw usage("--play takes an https URL or file:<id> (a My Files id)", 'lianki chat say --play https://example.com/a.mp3 "listen"');
  const kind = argv.kind === undefined ? undefined : String(argv.kind);
  if (kind !== undefined && kind !== "file" && kind !== "stream")
    throw usage("--kind is file or stream", 'lianki chat say --play https://radio.example/live --kind stream "live"');
  const title = argv.title === undefined ? undefined : String(argv.title).trim();
  return { src, ...(title ? { title } : {}), ...(kind ? { kind } : {}) };
}

async function cmdChatSay(c) {
  const play = playOf(c.argv);
  const token = await needToken(c);
  const parts = (c.argv.text ?? []).map(String);
  if (c.argv.stdin && parts.length > 0)
    throw usage("say takes its text or - (stdin), not both", 'lianki chat say "PR #12 is green"');
  const text = c.argv.stdin ? (await c.deps.readStdin()).trim() : parts.join(" ").trim();
  const apps = c.argv.app ?? [];
  if (
    apps.length > 4 ||
    apps.some((slug) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 40)
  )
    throw usage("--app needs up to four mini-app slugs");
  if (!text && !apps.length)
    throw usage("say needs text (or - to read it from stdin)", 'lianki chat say "PR #12 is green"');
  const { data } = await call(c, token, {
    method: "POST",
    path: CHAT_PATH,
    body: {
      op: "say",
      text: text || apps.map((slug) => `/m/${slug}`).join(" "),
      ...(apps.length ? { attachments: apps.map((slug) => ({ type: "app", slug })) } : {}),
      ...(c.argv.quiet ? { quiet: true } : {}),
      ...(c.argv.voice ? { voice: String(c.argv.voice) } : {}),
      // How it cuts into the reading when it arrives live: stop yours, or pause and go on.
      ...(c.argv.supersede ? { cut: "supersede" } : {}),
      ...(c.argv.interject ? { cut: "interject" } : {}),
      ...(play ? { play } : {}),
    },
  });
  emit(
    c,
    "chat say",
    { id: data.id, lane: data.lane ?? null },
    (d) => `sent ${d.id}${d.lane ? ` as 【${d.lane}】` : ""}`,
  );
}

/**
 * `lianki chat avatar <file.svg|->` / `--clear`: the token's own picture in the
 * chat. Plain SVG text only (never a link); the hub sanitizes it (an
 * allowlist of shapes, text and plain colours; at most 4 KB) and says what it
 * dropped. docs/lianki-dev-cli.md, "lianki chat".
 */
async function cmdChatAvatar(c) {
  const token = await needToken(c);
  let svg = null;
  if (!c.argv.clear) {
    const file = c.argv.file;
    if (!file && !c.argv.stdin) throw usage("avatar needs an SVG file, - (stdin) or --clear", "lianki chat avatar me.svg");
    svg = c.argv.stdin ? await c.deps.readStdin() : await (c.deps.readFile ?? ((f) => readFile(f, "utf8")))(String(file));
  }
  const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body: { op: "avatar", svg } });
  const dropped = Array.isArray(data.dropped) ? data.dropped : [];
  emit(c, "chat avatar", { avatar: data.avatar ?? null, dropped }, (d) =>
    d.avatar ? `avatar set (${String(d.avatar).slice(0, 12)})${d.dropped.length ? `; dropped: ${d.dropped.join(", ")}` : ""}` : "avatar cleared",
  );
}

async function cmdChatAsk(c) {
  const body = askBody(c.argv);
  const token = await needToken(c);
  if (!c.argv.wait) {
    const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body: { op: "ask", ...body } });
    return emit(c, "chat ask", { id: data.id, askId: data.askId, lane: data.lane ?? null, answer: null }, (d) => `asked ${d.askId}`);
  }
  const wait = parseDuration(c.argv.timeout ?? DEFAULT_WAIT);
  if (!wait) throw usage("--timeout is like 90s, 10m or 2h");
  let asked = null;
  const answered = await chatSocket(c, token, {
    mode: "reader",
    timeoutMs: wait,
    onReady: (ws) => ws.send(JSON.stringify({ type: "ask", ...body })),
    onEvent: (m) => {
      if (m.type === "asked") asked = m;
      if (m.type === "error" && !asked) throw new CliError("refused", EXIT.refused, `${c.site} refused it: ${m.error}`);
      return m.type === "answered" && asked && m.askId === asked.askId;
    },
  });
  const labels = answered.labels ?? {};
  emit(
    c,
    "chat ask",
    { id: asked.id, askId: asked.askId, answer: { choices: answered.answer?.choices ?? {}, labels, at: answered.answer?.at ?? null } },
    (d) => Object.values(d.answer.labels).flat().join(", "),
  );
}

async function cmdChatRead(c) {
  const token = await needToken(c);
  const limit = Number(c.argv.limit ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw usage("--limit must be 1–100");
  const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body: { op: "read", limit, ...readWindow(c.argv["after-seq"], c.argv["through-seq"]) } });
  const messages = Array.isArray(data.messages) ? data.messages : [];
  emit(c, "chat read", { thread: data.thread ?? null, lane: data.lane ?? null, messages,
    ...(typeof data.partnerStandardFlow === "boolean" ? { partnerStandardFlow: data.partnerStandardFlow } : {}),
    ...readCoverage(data) }, (d) =>
    d.messages.length ? d.messages.map(chatLine).join("\n") : "no messages",
  );
}

/** A stored file's name as a plain file name here: no folders, no control characters. */
const safeFileName = (name, id) =>
  String(name ?? "")
    .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 200) || `${id}.bin`;

/**
 * `chat attachment get <id>`: one file posted in this token's own thread
 * (chat:read). The server hands a single-use 60 s ticket; it rides in a
 * header, never the URL, and is never printed.
 */
async function cmdChatAttachmentGet(c) {
  const id = String(c.argv.id ?? "");
  if (!/^[0-9a-f]{20}$/.test(id)) throw usage("the id is the 20-character file id on a chat line");
  const token = await needToken(c);
  const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body: { op: "attachment", id } });
  const path = typeof data.path === "string" && data.path.startsWith("/api/my/inbox/") ? data.path : null;
  if (!path || typeof data.ticket !== "string") throw new CliError("server", EXIT.server, `${c.site} did not hand a ticket`);
  let r;
  try {
    r = await c.deps.fetch(new URL(path, c.base + "/"), {
      headers: { [String(data.header || "x-inbox-ticket")]: data.ticket },
      redirect: "manual",
    });
  } catch (e) {
    throw new CliError("network", EXIT.server, `cannot reach ${c.site}: ${e?.message ?? e}`);
  }
  if (r.status !== 200) throw new CliError("refused", EXIT.refused, `${c.site} refused the download (${r.status})`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const item = data.item && typeof data.item === "object" ? data.item : {};
  // The name is the sender's: prefixed with the id, and never written over an
  // existing file ("wx"), so a file named package.json or .env cannot clobber one here.
  const file = join(String(c.argv.out ?? "."), `${id}-${safeFileName(item.name, id)}`);
  try {
    await (c.deps.writeFile ?? (async (f, b) => {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(String(c.argv.out ?? "."), { recursive: true });
      await writeFile(f, b, { flag: "wx", mode: 0o600 });
    }))(file, bytes);
  } catch (e) {
    if (e?.code === "EEXIST") throw new CliError("exists", EXIT.refused, `${file} already exists; not overwritten (pick another --out)`);
    throw e;
  }
  emit(c, "chat attachment get", { id, name: item.name ?? null, type: item.type ?? null, size: bytes.length, file }, (d) => d.file);
}

async function cmdChatSeen(c) {
  const token = await needToken(c);
  const body = readAckBody(c.argv.seq);
  const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body });
  emit(c, "chat seen", data, () => "Read position saved");
}

async function cmdChatPrepare(c) {
  const token = await needToken(c);
  const text = (c.argv.text ?? []).map(String).join(" ").trim();
  if (!text || text.length > 6000) throw usage("prepare needs 1–6000 characters");
  const { data } = await call(c, token, { method: "POST", path: CHAT_PATH, body: { op: "prepare", input: { v: 1, requestId: randomId(), text, context: c.argv.context ? [{ from: "user", text: String(c.argv.context).slice(0, 2000) }] : [] } } });
  emit(c, "chat prepare", data, (d) => JSON.stringify(d));
}

const chatLine = (m) =>
  `${new Date(m.at).toISOString().slice(0, 19).replace("T", " ")}  ${m.from === "agent" ? m.label || "agent" : m.from}: ${m.text}`;

async function cmdChatListen(c) {
  if (c.argv.deliver || c.argv["filter-service"] || c.argv["dry-run"]) return cmdChatBridge(c);
  const token = await needToken(c);
  const history = Number(c.argv.history ?? 0);
  if (!Number.isInteger(history) || history < 0 || history > 100) throw usage("--history must be 0–100");
  // One JSON line an event, as it comes; stops on Ctrl-C, a revoke or an expiry.
  await chatSocket(c, token, {
    history,
    mode: c.argv.reader ? "reader" : "listener",
    ...(c.argv.reader ? {} : c.argv.system ? { scope: "system" } : c.argv.everyone ? { scope: "all" } : {}),
    onEvent: (m) => {
      if (m.type === "history") for (const x of m.messages ?? []) c.deps.out(c.json ? JSON.stringify({ type: "chat", message: x, history: true }) : chatLine(x));
      else if (m.type === "chat") c.deps.out(c.json ? JSON.stringify(m) : chatLine(m.message));
      else if (c.json || m.type === "answered") c.deps.out(JSON.stringify(m));
      return false;
    },
  });
}

async function cmdChatBridge(c) {
  const grantReply = c.argv["reply-transport"] === "grant";
  if (c.argv.stdin && c.argv.thread === "own") throw usage("--thread needs a concrete server thread id; own is only an authenticated socket alias");
  const friends = Boolean(c.argv.friends);
  if (friends && c.argv.thread) throw usage("--friends and --thread are mutually exclusive");
  if ((friends || grantReply) && (!c.argv.stdin || !c.argv["grant-repo"]))
    throw usage("friend/grant delivery requires trusted --stdin and --grant-repo <checkout>");
  if ((friends || (c.argv.thread && c.argv.thread !== "owner")) && !grantReply)
    throw usage("non-owner stdin needs --reply-transport grant; an account token cannot reply to another thread");
  if (friends && c.argv.polish) throw usage("--polish is owner-only; friends receive suggestions without history edits");
  if (c.argv.thread && !c.argv.stdin) throw usage("--thread applies only to trusted --stdin input; a direct socket uses the authenticated thread");
  if (c.argv.polish && (!c.argv.stdin || !c.argv["grant-repo"] || (c.argv.thread && c.argv.thread !== "owner")))
    throw usage("--polish requires trusted owner --stdin and --grant-repo <checkout>; API tokens cannot edit chat messages");
  const target = c.argv.deliver;
  if (!target && !c.argv["dry-run"]) throw usage("bridge needs --deliver <ay target> or --dry-run");
  const service = c.argv["filter-service"];
  if (service) {
    const u = new URL(service);
    if (u.username || u.password || u.search || u.hash || !/^https?:$/.test(u.protocol) ||
      (u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
      throw usage("--filter-service must be HTTPS or loopback HTTP, without credentials or query");
  }
  const jobs = new Set();
  let failed;
  let stopInput;
  const controller = new AbortController();
  let signalFailure;
  const failure = new Promise((resolve) => { signalFailure = resolve; });
  const config = bridgeConfig(c.deps.env);
  const history = Number(c.argv.history ?? config.contextLines);
  if (!Number.isInteger(history) || history < 0 || history > 100) throw usage("--history must be 0–100");
  let accountToken;
  const makeReceiver = (thread) => {
  const bridge = createChatBridge({
    api: c.base,
    config,
    thread,
    principal: grantReply && thread !== "owner" ? { type: "friend", thread, authority: "friend-chat-only" } : undefined,
    replyCommand: grantReply ? () => ["bun", join(c.argv["grant-repo"], "scripts/dev/eval.ts"), "say", "--no-pair", "--to", thread, "<reply>"] : undefined,
    addressed: (text) => /(?:codex|claude|小可|小克|linky|lianki|帮我|请你|帮忙|修复|实现|部署|提交|合并|检查|继续|撤销|停止|重试|please|could you|can you)/iu.test(text),
    deliver: async (body) => {
      if (c.argv["dry-run"]) return c.deps.out(body);
      if (controller.signal.aborted) throw new Error("chat delivery stopped");
      let timer;
      let onAbort = () => {};
      try {
        return await Promise.race([
          (c.deps.deliver ?? ayDeliver)(String(target), c.argv.cwd, body, { signal: controller.signal }),
          new Promise((_, reject) => {
            onAbort = () => reject(new Error("chat delivery stopped"));
            controller.signal.addEventListener("abort", onAbort, { once: true });
            timer = setTimeout(() => reject(new Error("chat delivery timed out")), config.deliveryTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onAbort);
      }
    },
    report: (data) => c.deps.err(JSON.stringify(data)),
  });
  const receiver = createChatReceiver({
    bridge, thread, lockScope: Boolean(c.argv.stdin), config: turnConfig(c.deps.env), requestId: () => randomId(),
    report: (data) => c.deps.err(JSON.stringify(data)),
    onError: (e) => { failed ??= e; signalFailure(e); controller.abort(); stopInput?.(); },
    polish: c.argv.polish && !c.argv["dry-run"] ? (turn, suggestion) => applyGrantPolish(c.argv["grant-repo"], turn, suggestion, { signal: controller.signal }) : undefined,
    prepare: c.argv.ai === "off" ? undefined : async (input) => {
      if (service) return filterDecision(service, { v: 1, message: { text: input.text.slice(0, config.lineChars), source: "stt" }, context: input.context }, {
        fetch: c.deps.fetch, token: c.deps.env.LIANKI_CHAT_FILTER_TOKEN, timeoutMs: config.timeoutMs,
      });
      let signal;
      try {
        accountToken ??= await needToken(c);
        signal = AbortSignal.timeout(config.timeoutMs);
        const res = await c.deps.fetch(`${c.base}${CHAT_PATH}`, {
          method: "POST", headers: { authorization: `Bearer ${accountToken}`, "content-type": "application/json" },
          body: JSON.stringify({ op: "prepare", input }), signal,
        });
        if (!res.ok) {
          c.deps.err(JSON.stringify({ type: "prepare-unavailable", reason: "prepare-http", status: res.status }));
          return { action: "forward", turn: "uncertain", reason: "unavailable" };
        }
        const result = await res.json();
        if (result?.ok && result.verdict?.v === 1) return result.verdict;
        c.deps.err(JSON.stringify({ type: "prepare-unavailable", reason: result?.error ?? "server", ...(Number.isInteger(result?.status) ? { status: result.status } : {}) }));
      } catch (e) {
        c.deps.err(JSON.stringify({ type: "prepare-unavailable", reason: signal?.aborted ? "prepare-timeout" : e instanceof SyntaxError ? "prepare-invalid-json" : "network-or-auth" }));
      }
      return { action: "forward", turn: "uncertain", reason: "unavailable" };
    },
  });
  return receiver;
  };
  const inboxConfig = Object.fromEntries(Object.entries(INBOX_DEFAULTS).map(([key, fallback]) => {
    const value = Number(c.deps.env[`LIANKI_CHAT_INBOX_${key.replace(/[A-Z]/g, (s) => `_${s}`).toUpperCase()}`]);
    return [key, Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback];
  }));
  const receiver = friends ? createFriendInbox({ createReceiver: makeReceiver, config: inboxConfig }) : makeReceiver(c.argv.thread ?? "owner");
  const accept = (event) => {
    const job = receiver.accept(event);
    jobs.add(job);
    void job.then(() => jobs.delete(job), (e) => {
      jobs.delete(job);
      failed ??= e;
      signalFailure(e);
      controller.abort();
      stopInput?.();
    });
    return job;
  };
  try {
    if (c.argv.stdin) {
      // Stream rather than readStdin(): voice messages must reach the agent before EOF.
      const input = c.deps.bridgeInput ?? process.stdin;
      const lines = createInterface({ input, crlfDelay: Infinity });
      stopInput = () => lines.close();
      for await (const line of lines) {
        if (failed) throw failed;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        accept(event);
      }
    } else {
      const token = await needToken(c);
      await chatSocket(c, token, { history, mode: "listener", onEvent: async (m) => {
        if (failed) throw failed;
        await accept(m);
        return false;
      } });
    }
  } catch (e) {
    failed ??= e;
  } finally {
    if (!failed) await Promise.race([Promise.allSettled(jobs), failure]);
    if (!failed) await Promise.race([receiver.finish(), failure]);
    receiver.stop();
    controller.abort();
  }
  if (failed) throw failed;
}

// ── mcp ───────────────────────────────────────────────────────────────────

/** `lianki mcp`: the local MCP server (mcp.mjs), loaded only for this command. */
// ── progress ──────────────────────────────────────────────────────────────
//
// Your work on the user's live task list (the state tree), with a token that
// holds the `progress` permission (site owners' tokens only). The hub records
// every report under the token's name; --agent, when given, must be that name.

const progressCall = (c, token, path, body) =>
  call(c, token, { method: body === undefined ? "GET" : "POST", path: `${PROGRESS_PATH}${path}`, body });

async function cmdProgressReport(c) {
  const body = reportBody(c.argv);
  const token = await needToken(c);
  const { data } = await progressCall(c, token, "", body);
  emit(c, "progress", data, entryLine);
}

async function cmdProgressBatch(c) {
  if (c.argv.file && !c.deps.readFile) throw usage("--file is not available here; pass the JSON list");
  const text = c.argv.file ? await c.deps.readFile(String(c.argv.file)) : c.argv.list;
  if (!text) throw usage("batch needs '<JSON list>' or --file <path.json>");
  const body = batchBody(text, c.argv["change-id"]);
  const token = await needToken(c);
  const { data } = await progressCall(c, token, "/batch", body);
  emit(c, "progress batch", data, batchLines);
  if (data.ok === false) return EXIT.refused;
}

async function cmdProgressAck(c) {
  const body = ackBody(c.argv.code);
  const token = await needToken(c);
  const { data } = await progressCall(c, token, "/ack", body);
  emit(c, "progress ack", data, (d) => `progress: acked ${d.id} (receipt ${body.code})`);
}

async function cmdProgressShow(c) {
  const token = await needToken(c);
  const { data } = await progressCall(c, token, "");
  const all = c.argv.all ? (await progressCall(c, token, `/history?limit=${HISTORY_LIMIT_DEFAULT}`)).data : null;
  const out = all ? { ...data, history: all.items ?? [] } : data;
  emit(c, "progress show", out, (d) => JSON.stringify(d, null, 2));
}

async function cmdProgressStats(c) {
  const since = sinceMs(c.argv.since);
  const token = await needToken(c);
  const { data } = await progressCall(c, token, "/stats");
  const stats = statsOf(data.done, { agent: c.argv.agent, since });
  emit(c, "progress stats", { since, agents: stats }, (d) => formatStats(d.agents));
}

async function cmdProgressHistory(c) {
  const since = c.argv.since ? sinceMs(c.argv.since) : undefined;
  const limit = Number(c.argv.limit ?? HISTORY_LIMIT_DEFAULT);
  if (!Number.isInteger(limit) || limit < 1) throw usage("--limit must be a whole number");
  const token = await needToken(c);
  const { data } = await progressCall(c, token, `/history?limit=${limit}`);
  const items = (Array.isArray(data.items) ? data.items : []).filter(
    (h) => (!c.argv.agent || h.agent === c.argv.agent) && (since === undefined || Number(h.endedAt) >= Date.now() - since),
  );
  emit(c, "progress history", { items }, (d) => formatHistory(d.items));
}

const recordingLine = (x) =>
  `${new Date(x.at).toISOString().slice(0, 19).replace("T", " ")}  ${x.id}  ${(Number(x.durationMs ?? 0) / 1000).toFixed(1)}s${x.speaker ? `  [${x.speaker}]` : ""}${x.text ? `  ${x.text}` : ""}`;

async function cmdRecordingsList(c) {
  const query = recordingsListQuery({
    day: c.argv.day,
    before: c.argv.before,
    limit: c.argv.limit,
  });
  const token = await needToken(c);
  const { data } = await call(c, token, { path: RECORDINGS_PATH, query });
  const clips = (Array.isArray(data.clips) ? data.clips : []).map(clipSummary);
  const out = query.day
    ? { day: data.day ?? query.day, clips }
    : { clips, more: Boolean(data.more) };
  emit(c, "recordings list", out, (d) =>
    d.clips.length ? d.clips.map(recordingLine).join("\n") : "no recordings",
  );
}

async function cmdRecordingsGet(c) {
  const id = validateRecordingId(c.argv.id);
  const token = await needToken(c);
  const { bytes, contentType } = await callBytes(c, token, {
    path: RECORDINGS_PATH,
    query: { clip: id },
    accept: "audio/wav",
    maxBytes: RECORDING_MAX_BYTES,
  });
  if (!bytes.length) throw new CliError("server", EXIT.server, `${c.site} returned empty audio`);
  const outDir = String(c.argv.out ?? ".");
  const file = join(outDir, `${id}.wav`);
  try {
    await (
      c.deps.writeFile ??
      (async (f, b) => {
        const { mkdir, writeFile } = await import("node:fs/promises");
        await mkdir(outDir, { recursive: true });
        await writeFile(f, b, { flag: "wx" });
      })
    )(file, bytes);
  } catch (e) {
    if (e?.code === "EEXIST")
      throw new CliError(
        "exists",
        EXIT.refused,
        `${file} already exists; not overwritten (pick another --out)`,
      );
    throw e;
  }
  const ct = String(contentType ?? "").trim();
  const mimeType = ct.toLowerCase().startsWith("audio/")
    ? ct.split(";")[0].trim().toLowerCase()
    : "audio/wav";
  emit(c, "recordings get", { id, mimeType, bytes: bytes.length, file }, (d) => d.file);
}

async function cmdMcp(c) {
  const { serveMcp } = await import("./mcp.mjs");
  await serveMcp(c);
}

// ── Parser ────────────────────────────────────────────────────────────────

const EPILOG =
  "Run `lianki <command> --help` for a command's options. Add --json for machine output.\n" +
  "Agents: LIANKI_TOKEN=lk_… (or --token) instead of signing in; --api or $LIANKI_URL for another site.\n" +
  "Exit codes: 0 ok, 1 usage, 2 auth, 3 not found, 4 network/server, 5 refused.";

function build(args, deps, box) {
  const act = (fn) => (argv) => {
    box.task = (async () => fn(context(argv, deps)))();
  };
  const examples = (y, list) => list.reduce((acc, [cmd, what]) => acc.example(cmd, what), y);
  const sub = (y) => y.demandCommand(1, "").strict();

  return yargs(args)
    .scriptName("lianki")
    .usage("lianki <command> — Lianki spaced repetition from the terminal")
    .option("json", { type: "boolean", describe: "Machine output: one JSON object (schema v1)", global: true })
    .option("token", { type: "string", describe: "API token for this call (or - for stdin)", global: true, hidden: true })
    .option("api", { type: "string", describe: "Lianki site (default https://lianki.com, or $LIANKI_URL)", global: true, hidden: true })
    .command("app", "Publish a mini-app", (y) => sub(y).command("publish", "Publish local HTML and a JSON manifest (no chat post)", (y) => y.option("manifest", {type: "string", demandOption: true, describe: "Manifest JSON file"}).option("html", {type: "string", demandOption: true, describe: "HTML file"}), act(cmdAppPublish)))
    .command("auth", "Sign in, check, sign out", (y) =>
      examples(
        sub(y)
          .usage("lianki auth <login|status|logout>")
          .command(
            "login",
            "Sign in (browser by default; --token for agents)",
            (y) =>
              examples(
                y
                  .option("browser", { type: "boolean", describe: "Open the browser even when stdin is not a terminal" })
                  .option("open", { type: "boolean", default: true, describe: "Open the browser (--no-open: only print the link)" })
                  .epilogue("Agents: skip the browser with LIANKI_TOKEN=lk_… (no login needed) or --token. --api or $LIANKI_URL picks another site."),
                [
                  ["lianki auth login", "approve in the browser; the token goes to the Keychain"],
                  ["lianki auth login --token - < token.txt", "store a token made in lianki.com/my/preferences → API Tokens"],
                ],
              ),
            act(cmdLogin),
          )
          .command("status", "Who am I signed in as?", (y) => examples(y, [["lianki auth status --json", "check before a script runs"]]), act(cmdStatus))
          .command("logout", "Revoke the token on the server and forget it", (y) => examples(y, [["lianki auth logout", ""]]), act(cmdLogout)),
        [["lianki auth login", "sign in through the browser"]],
      ),
    )
    .command("token", "This token's own child tokens (for its subagents)", (y) =>
      sub(y).command("child", "Child tokens: create, list, revoke", (y) =>
        examples(
          sub(y)
            .usage("lianki token child <create|list|revoke>")
            .command(
              "create",
              "Mint a short-lived child token for one of your subagents; prints the secret once",
              (y) =>
                y
                  .option("name", { type: "string", demandOption: true, describe: "The subagent's name (up to 12 characters); shown as <lane>·<name>" })
                  .option("scopes", { type: "string", describe: "Comma-separated permissions, a subset of this token's (default chat:read,chat:write)" })
                  .option("ttl", { type: "string", describe: "How long it lives: 90m, 2h (default from the site, never past this token's expiry)" })
                  .epilogue("Needs the token:mint-child permission (the owner switches it on the token's row). The secret goes to stdout only; hand it to that subagent as LIANKI_TOKEN and never post it."),
              act(cmdTokenChildCreate),
            )
            .command("list", "This token's live child tokens", (y) => y, act(cmdTokenChildList))
            .command(
              "revoke <id>",
              "Revoke one child token (its id, or the start of it from list)",
              (y) => y.positional("id", { type: "string", describe: "The child's id" }),
              act(cmdTokenChildRevoke),
            ),
          [
            ['LIANKI_TOKEN=$(lianki token child create --name 子1 --ttl 2h) lianki chat say "hi"', "the subagent posts as 「小克·子1」"],
            ["lianki token child list", "live children"],
          ],
        ),
      ),
    )
    .command(
      "next",
      "The next card to review",
      (y) =>
        examples(
          y
            .option("exclude-url", { type: "string", describe: "Skip this url" })
            .option("exclude-domains", { type: "string", describe: "Comma-separated domains to skip" }),
          [
            ["lianki next", "url and title of the next due card"],
            ["lianki next --json | jq -r .data.card.url", "just the url"],
          ],
        ),
      act(cmdNext),
    )
    .command(
      "review <url> <rating>",
      "Grade a card: again, hard, good, easy",
      (y) =>
        examples(
          y
            .positional("url", { type: "string", describe: "The card's url" })
            .positional("rating", { type: "string", describe: "again | hard | good | easy (or 1–4)" }),
          [["lianki review https://example.com/article good", "next review in a few days"]],
        ),
      act(cmdReview),
    )
    .command(
      "due",
      "List due cards",
      (y) =>
        examples(
          y
            .option("limit", { type: "number", default: 20, describe: "Most cards to list" })
            .option("exclude-domains", { type: "string", describe: "Comma-separated domains to skip" }),
          [["lianki due --limit 5", "the five most overdue cards"]],
        ),
      act(cmdDue),
    )
    .command(
      "add <url>",
      "Add a page as a card",
      (y) =>
        examples(
          y
            .positional("url", { type: "string", describe: "The page to learn" })
            .option("title", { type: "string", describe: "Card title" }),
          [['lianki add https://example.com/article --title "Example"', ""]],
        ),
      act(cmdAdd),
    )
    .command(
      "get <url>",
      "Look up one card",
      (y) => examples(y.positional("url", { type: "string", describe: "The card's url" }), [["lianki get https://example.com/article", "exit 3 if there is none"]]),
      act(cmdGet),
    )
    .command(
      "delete <url>",
      "Delete a card (asks first; --yes to skip)",
      (y) =>
        examples(
          y.positional("url", { type: "string", describe: "The card's url" }).option("yes", { alias: "y", type: "boolean", describe: "Do not ask" }),
          [["lianki delete https://example.com/article --yes", ""]],
        ),
      act(cmdDelete),
    )
    .command(
      "move <from> <to>",
      "Change a card's url",
      (y) =>
        examples(
          y.positional("from", { type: "string", describe: "Current url" }).positional("to", { type: "string", describe: "New url" }),
          [["lianki move http://old.example/a https://new.example/a", ""]],
        ),
      act(cmdMove),
    )
    .command("stats", "How many cards, how many due", (y) => examples(y, [["lianki stats --json", ""]]), act(cmdStats))
    .command("settings", "Read and change your account settings", (y) =>
      examples(
        sub(y)
          .usage("lianki settings <list|get|set>")
          .command("list", "Every setting and its value", (y) => examples(y, [["lianki settings list --json", ""]]), act(cmdSettingsList))
          .command(
            "get <key>",
            "One setting's value",
            (y) => examples(y.positional("key", { type: "string", describe: "Setting name (see settings list)" }), [["lianki settings get chat-voice.rate", ""]]),
            act(cmdSettingsGet),
          )
          .command(
            "set <key> <value>",
            "Change a setting (value as JSON or a bare word)",
            (y) =>
              examples(
                y
                  .positional("key", { type: "string", describe: "Setting name (see settings list)" })
                  .positional("value", { type: "string", describe: 'true, 1.25, light, \'["/words"]\'' }),
                [
                  ["lianki settings set words.readAloud true", ""],
                  ["lianki settings set chat-voice.rate 1.25", ""],
                ],
              ),
            act(cmdSettingsSet),
          ),
        [["lianki settings list", ""]],
      ),
    )
    .command("chat", "Your own chat thread: send, say, ask, avatar, read, listen, bridge", (y) =>
      examples(
        sub(y)
          .usage("lianki chat <send|say|ask|read|listen|bridge> — your own chat thread only; lines show the token's name")
          .command(
            ["say [text..]", "send [text..]"],
            "Post a line (- reads it from stdin)",
            (y) =>
              examples(
                y
                  .positional("text", { type: "string", describe: "The line" })
                  .option("app", { type: "string", array: true, describe: "Attach a published mini-app slug (up to four)" })
                  .option("quiet", { type: "boolean", describe: "Shown, never read aloud" })
                  .option("voice", { type: "string", describe: "Read this line in another voice: main | calm | bright, device:<name>, melo:<lang>" })
                  .option("supersede", {
                    type: "boolean",
                    describe: "Makes your earlier lines moot: stops reading them, reads this one first",
                    conflicts: "interject",
                  })
                  .option("interject", {
                    type: "boolean",
                    describe: "Urgent: pauses the line being read, reads this one, then goes on",
                  })
                  .option("play", {
                    type: "string",
                    describe: "Audio the phone plays on this line: an https URL (file or stream) or file:<id> (needs chat:play)",
                  })
                  .option("title", { type: "string", describe: "With --play: a short name on its play button" })
                  .option("kind", { type: "string", describe: "With --play: file or stream (default: from the URL)" })
                  .option("stdin", { type: "boolean", hidden: true }),
                [
                  ['lianki chat say "PR #12 is green"', "→ 【<token name>】PR #12 is green"],
                  ['lianki chat say --voice main "hi"', "read in main's voice instead of the lane's"],
                  ['lianki chat say --play https://example.com/hello.mp3 "listen to this"', "a line with a ▶ on the phone"],
                  ["git log -1 --format=%s | lianki chat say -", ""],
                ],
              ),
            act(cmdChatSay),
          )
          .command(
            "ask",
            "Post an ask card; only your tap on lianki.com answers it",
            (y) =>
              examples(
                y
                  .option("q", { type: "string", describe: "The question" })
                  .option("opt", { type: "string", array: true, describe: "An option (1–8; repeat)" })
                  .option("recommend", { type: "number", describe: "Mark option n as recommended" })
                  .option("multi", { type: "boolean", describe: "More than one option may be picked" })
                  .option("wait", { type: "boolean", describe: "Wait for the tap and print the answer" })
                  .option("timeout", { type: "string", describe: `How long --wait waits (default ${DEFAULT_WAIT})` }),
                [['lianki chat ask --q "Ship it?" --opt Yes --opt No --recommend 1 --wait', "prints the option tapped"]],
              ),
            act(cmdChatAsk),
          )
          .command(
            "avatar [file]",
            "Set your picture in the chat from an SVG file (- reads stdin); --clear removes it",
            (y) =>
              examples(
                y
                  .positional("file", { type: "string", describe: "An SVG file (plain shapes, text and colours; at most 4 KB)" })
                  .option("clear", { type: "boolean", describe: "Remove it (back to the generated mark)" })
                  .option("stdin", { type: "boolean", hidden: true }),
                [
                  ["lianki chat avatar me.svg", "lines from this token show it"],
                  ["lianki chat avatar --clear", ""],
                ],
              ),
            act(cmdChatAvatar),
          )
          .command(
            "read",
            "The latest lines",
            (y) => examples(y.option("limit", { type: "number", default: 30, describe: "How many (1–100)" })
              .option("after-seq", { type: "number", describe: "Recover after this sequence (exclusive)" })
              .option("through-seq", { type: "number", describe: "Recover through this sequence (inclusive; requires --after-seq)" }), [["lianki chat read --limit 10 --json", ""]]),
            act(cmdChatRead),
          )
          .command(
            "seen",
            "Explicitly acknowledge the last sequence you actually read",
            (y) => y.option("seq", { type: "number", demandOption: true, describe: "Last sequence actually consumed; passive listening does not count" }),
            act(cmdChatSeen),
          )
          .command(
            "attachment",
            "A file posted in your own chat",
            (y) =>
              y
                .command(
                  "get <id>",
                  "Download one file from a line of your chat (single-use ticket)",
                  (z) =>
                    examples(
                      z.positional("id", { type: "string", describe: "The file id on the chat line (attachments[].id)" })
                        .option("out", { type: "string", default: ".", describe: "Folder to save it in" }),
                      [["lianki chat attachment get 0123456789abcdef0123 --out /tmp/li", "saves it under its own name"]],
                    ),
                  act(cmdChatAttachmentGet),
                )
                .demandCommand(1),
          )
          .command(
            "listen",
            "Follow the thread live (one JSON line an event with --json)",
            (y) =>
              examples(y.option("history", { type: "number", default: 0, describe: "First print the last n lines (0–100; memory only with --deliver)" })
                .option("reader", { type: "boolean", describe: "Listen as a reader, not a resident listener (the lane's mode in the chat)" })
                .option("everyone", { type: "boolean", describe: "Tell the chat this listener's agent hears every line (the other agents' too), not only the owner's" })
                .option("system", { type: "boolean", describe: "Tell the chat this listener's agent hears every line and the system notices too (implies --everyone)" })
                .option("deliver", { type: "string", describe: "Optionally bridge to this ay agent target" })
                .option("cwd", { type: "string", describe: "Agent directory for ay target ." })
                .option("filter-service", { type: "string", describe: "Optional AI filter URL for --deliver" })
                .option("ai", { choices: ["cloud", "off"], default: "cloud", describe: "Turn preparation via the existing account's Cloudflare AI service" })
                .option("dry-run", { type: "boolean", describe: "Print bridge handoffs without delivering" }), [
                ["lianki chat listen --json | jq -c 'select(.type==\"chat\")'", "every new line"],
              ]),
            act(cmdChatListen),
          )
          .command(
            "prepare [text..]",
            "Classify, join and polish a turn using the account's cloud AI credits; posts nothing",
            (y) => y.positional("text", { type: "string" }).option("context", { type: "string", describe: "Optional prior utterance" }),
            act(cmdChatPrepare),
          )
          .command(
            "bridge",
            "Compose live chat, optional AI filtering and delivery to a Codex/Claude agent via ay",
            (y) => y
              .option("deliver", { type: "string", describe: "ay target (PID, keyword or .); no fixed agent" })
              .option("cwd", { type: "string", describe: "Agent working directory for ay target ." })
              .option("stdin", { type: "boolean", describe: "Read listen/eval NDJSON instead of opening a socket" })
              .option("thread", { type: "string", describe: "Trusted input thread for --stdin (default owner; socket derives it from auth)" })
              .option("history", { type: "number", describe: "Recent lines used as memory only (0–100)" })
              .option("polish", { type: "boolean", describe: "Opt in to guarded owner-grant edit/merge via --stdin; retains raw/undo" })
              .option("grant-repo", { type: "string", describe: "Checkout with the existing owner chat grant and eval.ts" })
              .option("reply-transport", { choices: ["own", "grant"], default: "own", describe: "Own-account chat send or explicitly authorized grant reply transport" })
              .option("friends", { type: "boolean", describe: "Multiplex friend threads from trusted grant stdin; excludes owner" })
              .option("filter-service", { type: "string", describe: "Optional v1 filter service URL; failures forward" })
              .option("ai", { choices: ["cloud", "off"], default: "cloud", describe: "Cloud turn preparation or bounded raw assembly only" })
              .option("dry-run", { type: "boolean", describe: "Print handoffs without delivering or replying" }),
            act(cmdChatBridge),
          )
          .epilogue(
            "Needs a token with the chat permissions (lianki.com/my/preferences → API tokens). An agent lane uses its own token: LIANKI_TOKEN=lk_… lianki chat say …",
          ),
        [['lianki chat say "hello"', ""]],
      ),
    )
    .command("progress", "Report your work to the user's task list (state tree)", (y) =>
      examples(
        y
          .usage("lianki progress [report|batch|ack|show|stats|history] — your work on the user's task list, as the token's name")
          .command(
            ["report", "$0"],
            "Report one task (the default)",
            (y) =>
              examples(
                y
                  .option("path", { type: "string", describe: "The task's place in the tree, e.g. /words/swipe" })
                  .option("id", { type: "string", describe: "A slug instead of --path (with --parent)" })
                  .option("parent", { type: "string", describe: "The parent of a slug id" })
                  .option("task", { type: "string", describe: '"name: description" — a short name (≤ 20 columns), then what it is' })
                  .option("status", { type: "string", choices: PROGRESS_STATUSES, describe: "Where it stands" })
                  .option("done", { type: "boolean", describe: "Short for --status done" })
                  .option("pct", { type: "string", describe: "How far along, 0–100" })
                  .option("eta", { type: "string", describe: "Your estimate: 30m, 1h30m, a range 12m-63m, or an ISO time" })
                  .option("late", { type: "string", describe: "Past the estimate: why, with the new --eta (the user is told)" })
                  .option("confirm", { type: "boolean", describe: "The estimate still holds (before it runs out)" })
                  .option("note", { type: "string", describe: "Free text on the node" })
                  .option("pr", { type: "string", describe: "A pull request number, or several: 703,707" })
                  .option("needs", { type: "string", describe: "What someone must do (with --who when blocked)" })
                  .option("who", { type: "string", describe: "Who can act now: owner or a name" })
                  .option("verified", { type: "string", describe: "With --done: the evidence (a merged PR, a test, a link)" })
                  .option("unverified", { type: "boolean", describe: "With --done: done, not confirmed (the default)" })
                  .option("kind", { type: "string", choices: PROGRESS_KINDS, describe: "The node's kind" })
                  .option("ref", { type: "string", describe: "A related node" })
                  .option("action", { type: "string", describe: "A command or URL that acts on it" })
                  .option("link", { type: "string", describe: "A link to show" })
                  .option("rev", { type: "string", describe: "Only write over this revision" })
                  .option("change-id", { type: "string", describe: "One change across several reports" })
                  .option("agent", { type: "string", describe: "Your name; must be the token's name (the default)" })
                  .option("human", { type: "boolean", hidden: true })
                  .option("ended", { type: "string", hidden: true }),
                [
                  ['lianki progress --path /words/swipe --task "Swipe fix: the card snaps back" --status doing --pct 40 --eta 30m', ""],
                  ['lianki progress --path /words/swipe --task "Swipe fix: the card snaps back" --status doing --eta 20m --late "CI queue was slow"', "past the estimate"],
                  ['lianki progress --path /words/swipe --task "Swipe fix: the card snaps back" --done --verified "pr #310 merged"', ""],
                ],
              ),
            act(cmdProgressReport),
          )
          .command(
            "batch [list]",
            "Several reports as one change (a JSON list of flag objects)",
            (y) =>
              examples(
                y
                  .positional("list", { type: "string", describe: "JSON: [{\"path\": \"/x/a\", \"task\": \"A: …\", \"status\": \"doing\", \"eta\": \"20m\"}, …]" })
                  .option("file", { type: "string", describe: "Read the list from this file" })
                  .option("change-id", { type: "string", describe: "The change id (else the hub makes one)" }),
                [["lianki progress batch '[{\"path\":\"/x/a\",\"task\":\"A: one\",\"status\":\"doing\",\"eta\":\"20m\"}]'", ""]],
              ),
            act(cmdProgressBatch),
          )
          .command(
            "ack <code>",
            'Acknowledge an "ETA reached" line by its receipt code',
            (y) => examples(y.positional("code", { type: "string", describe: "The 6-character code" }), [["lianki progress ack k3x9qa", ""]]),
            act(cmdProgressAck),
          )
          .command(
            "show",
            "The live tree (JSON)",
            (y) => examples(y.option("all", { type: "boolean", describe: "With the done history" }), [["lianki progress show --all", ""]]),
            act(cmdProgressShow),
          )
          .command(
            "stats",
            "Your done tasks: estimate vs actual, median ratio",
            (y) =>
              examples(
                y
                  .option("agent", { type: "string", describe: "One agent's tasks" })
                  .option("since", { type: "string", default: STATS_SINCE_DEFAULT, describe: "How far back (7d, 30d)" }),
                [["lianki progress stats --since 30d", ""]],
              ),
            act(cmdProgressStats),
          )
          .command(
            "history",
            "Done nodes, newest first",
            (y) =>
              y
                .option("agent", { type: "string", describe: "One agent's nodes" })
                .option("since", { type: "string", describe: "How far back (30d)" })
                .option("limit", { type: "number", describe: `At most this many (default ${HISTORY_LIMIT_DEFAULT})` }),
            act(cmdProgressHistory),
          )
          .epilogue(
            "Needs a token with the 'Report progress' permission (lianki.com/my/preferences → API tokens; site owners' tokens only). The hub records every report as the token's name. Rules: report at start with --eta, at milestones, when blocked, and when done; past the estimate, report again within 5 minutes with a new --eta and --late \"why\".",
          ),
        [['lianki progress --path /dev/cli --task "CLI: progress verbs" --status doing --eta 30m', ""]],
      ),
    )
    .command(
      "recordings",
      "Read your own mic recordings (requires recordings:read)",
      (y) =>
        examples(
          sub(y)
            .usage("lianki recordings <list|get>")
            .command(
              "list",
              "List your mic recordings (metadata and transcripts, newest first)",
              (y) =>
                examples(
                  y
                    .option("limit", {
                      type: "number",
                      describe: `How many clips (1–${RECORDING_LIST_MAX}, default ${RECORDING_LIST_DEFAULT})`,
                    })
                    .option("before", {
                      type: "number",
                      describe: "Clips recorded before this epoch timestamp (ms)",
                    })
                    .option("day", {
                      type: "string",
                      describe:
                        "One UTC calendar day YYYY-MM-DD (oldest first; cannot combine with --before/--limit)",
                    }),
                  [
                    ["lianki recordings list --limit 10 --json", "latest 10 recordings"],
                    ["lianki recordings list --day 2026-11-27 --json", "one UTC day"],
                  ],
                ),
              act(cmdRecordingsList),
            )
            .command(
              "get <id>",
              "Download one recording's WAV audio",
              (y) =>
                examples(
                  y
                    .positional("id", {
                      type: "string",
                      describe: "The clip id (from recordings list)",
                    })
                    .option("out", {
                      type: "string",
                      default: ".",
                      describe: "Folder to save <id>.wav in",
                    }),
                  [["lianki recordings get abcdefghijklmnop --out /tmp/rec", "saves <id>.wav"]],
                ),
              act(cmdRecordingsGet),
            )
            .epilogue(
              "Needs a token with recordings:read (lianki.com/my/preferences → API tokens; dev accounts only). Never writes or deletes recordings.",
            ),
          [["lianki recordings list --limit 5", ""]],
        ),
    )
    .command(
      "whoami",
      "Show this token's agent identity (works before naming)",
      (y) => examples(y, [["lianki whoami --json", "inspect identity, scopes, untitled status"]]),
      act(cmdWhoami),
    )
    .command(
      "set-name <name>",
      "Set this agent identity's display name on first connect",
      (y) =>
        examples(
          y.positional("name", { type: "string", describe: "Display name (1-40 characters)" }),
          [['lianki set-name "Claude Desktop"', "name this identity"]],
        ),
      act(cmdSetName),
    )
    .command(
      "mcp",
      "Run a local MCP server for your AI app (stdio)",
      (y) =>
        examples(
          y
            .option("allow-audio", {
              type: "boolean",
              default: false,
              describe:
                "Expose recording transcripts (lianki_recordings_list) and WAV audio (lianki_recordings_audio) over stdio MCP (sends recordings to whatever model reads this MCP)",
            })
            .epilogue(
              "Tools for your cards and chat, only those the token allows; no deletes.\n" +
                "Uses the token from `lianki auth login` (or LIANKI_TOKEN).\n" +
                "By default, stdio `lianki mcp` exposes recording metadata only (`id`, `at`, `durationMs`)\n" +
                "and withholds both transcripts and raw audio (local stdio transport does not\n" +
                "guarantee local inference). Opt in with --allow-audio or LIANKI_MCP_ALLOW_AUDIO=1\n" +
                "(sends recordings to whatever model reads this MCP).\n" +
                "Plain `lianki recordings list` and `lianki recordings get` always work locally.\n" +
                "stdout is the protocol; messages go to stderr.",
            ),
          [
            ["claude mcp add lianki -- npx -y lianki mcp", "Claude Code"],
            ['{"mcpServers": {"lianki": {"command": "npx", "args": ["-y", "lianki", "mcp"]}}}', "Claude Desktop, Cursor"],
          ],
        ),
      act(cmdMcp),
    )
    .example("lianki auth login", "sign in through the browser")
    .example("lianki next --json", "the next due card, for a script")
    .demandCommand(1, "")
    .strict()
    .epilogue(EPILOG)
    .alias("h", "help")
    .version(deps.version)
    .alias("v", "version")
    .wrap(Math.min(100, deps.columns || 100))
    .exitProcess(false)
    .fail((msg, err) => {
      throw err ?? usage(msg || "usage error", "lianki --help");
    });
}

function report(deps, json, e) {
  const err =
    e instanceof CliError ? e : new CliError("internal", EXIT.server, String(e?.message ?? e));
  if (json)
    deps.err(
      JSON.stringify({
        v: SCHEMA_VERSION,
        ok: false,
        error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}), ...(err.needScope ? {needScope: err.needScope, requestUrl: err.requestUrl} : {}) },
        exit: err.exit,
      }),
    );
  else deps.err(`lianki: ${err.message}${err.hint ? `\n  try: ${err.hint}` : ""}`);
  return err.exit;
}

/** Runs one command line; resolves to the exit code. */
export async function run(args, deps) {
  if (args.length === 0) {
    await run(["--help"], deps);
    return EXIT.usage;
  }
  // yargs drops a bare `-` before any command sees it: `--token -` means
  // "from stdin", and `say -` (`say --quiet -`, `say --supersede -`, `say --interject -`) becomes `say --stdin`.
  args = args.flatMap((a, i) =>
    a === "-" && args[i - 1] === "--token"
      ? []
      : a === "--token" && args[i + 1] === "-"
        ? ["--token=-"]
        : a === "-" && ["say", "send", "--quiet", "--supersede", "--interject", "avatar"].includes(args[i - 1])
          ? ["--stdin"]
          : [a],
  );
  const json = args.includes("--json");
  const box = { task: null };
  let output = "";
  try {
    await new Promise((resolve, reject) => {
      build(args, deps, box).parse(args, {}, (err, _argv, out) => {
        output = out ?? "";
        if (err) reject(err);
        else resolve();
      });
    });
    if (output) deps.out(output.replace(/\n+$/, ""));
    if (!box.task) {
      if (!output) throw usage("missing command", "lianki --help");
      return EXIT.ok;
    }
    const code = await box.task;
    return typeof code === "number" ? code : EXIT.ok;
  } catch (e) {
    if (output && !(e instanceof CliError)) deps.err(output.replace(/\n+$/, ""));
    return report(deps, json, e);
  }
}
