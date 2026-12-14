/**
 * Fine-grained API tokens (`lk_…`), modelled on GitHub's fine-grained personal
 * access tokens (docs/secrets-and-auth.md, "API tokens"). One system for every
 * token: the userscript's, `lianki auth login`'s, and the agent lanes'.
 *
 * - **One account.** A token belongs to the account that made it: `user_id`
 *   (and the email) are fixed at creation and checked on every use, joined to
 *   the live `user` row. A token can never act for another account, and dies
 *   with its account (no row, no match) or a sign-out everywhere (all of the
 *   account's tokens are deleted, auth-impl.ts).
 * - **Explicit permissions**, chosen at creation from SCOPES (data, below).
 *   Nothing else is selectable: pairing, grants and admin are not
 *   permissions a token can hold (FORBIDDEN_SCOPES), so no route can ask for
 *   them. A route asks for one scope; a token without it is refused.
 * - **`eval`, the site owner's alone** (OWNER_SCOPES; docs/secrets-and-auth.md,
 *   "Eval tokens"): run code on the owner's open pages with no pairing tap.
 *   Offered and accepted only for a session holding `dev`, at most
 *   EVAL_MAX_DAYS, and checked again at every use (lib/eval-token.ts).
 * - **Required expiry**, picked by the user: EXPIRY_DAYS or a date, at most
 *   MAX_EXPIRY_DAYS ahead. No silent "forever".
 * - **Last used**, written at most once a minute (LAST_USED_EVERY_MS).
 * - The secret is shown once; only its SHA-256 is stored. The token's public
 *   id is that hash (`id`); hub sockets and the audit log carry its first 16
 *   characters (`tag`). Neither is ever the token.
 *
 * - **Apps connected by OAuth** (docs/mcp-oauth.md, lib/mcp-oauth/*): their
 *   short-lived access tokens are rows here too, with `oauth_grant_id` set, so
 *   this one check decides for them exactly as for a token made by hand. Such
 *   a row is alive only while its grant exists and the flag `mcp.oauth` is on
 *   (OAUTH_LIVE). They are not listed or revoked one by one: the account sees
 *   and disconnects the app (its grant) instead.
 *
 * Rows from before scopes (0056_api_token_scopes.sql): `scopes` NULL reads as
 * LEGACY_SCOPES (cards and settings, never chat), `expires_at` NULL as no
 * expiry, `user_id` NULL as "the account with this email".
 */
import type { D1Like } from "@/lib/d1/types";
import { sha256Hex } from "@/lib/security/throttle";

export const TOKEN_RE = /^lk_[0-9a-f]{64}$/;

/**
 * Every permission a token can be given, in the order the token page lists
 * them. `group` is the page's heading. Adding one here is the only way a new
 * permission exists; a route then asks for it by id.
 */
export const SCOPES = [
  // Cards, reviews, word lists, settings, the study plan: everything a token
  // could do before scopes (the userscript, `lianki next/review/settings`).
  { id: "study", group: "study" },
  // The chat (`lianki chat`): only the account's own thread, the Learning
  // Partner's (for the owner, the owner's thread).
  { id: "chat:read", group: "chat" }, // read lines, listen
  { id: "chat:write", group: "chat" }, // post a line
  { id: "chat:ask", group: "chat" }, // post an ask card (only a tap answers it)
  // Publish single-file mini apps for this account; publication also requires chat:write.
  { id: "apps:publish", group: "apps" },
  { id: "chat:play", group: "chat" }, // post a line with audio his phone plays (`say --play`)
  // Have a speech transcript polished by our model, paid from this account's
  // credits (POST /api/mic/polish; docs/mic-polish-api.md): the otoji.org/mic
  // userscript's server. Spends credits; nothing else of the account is reached.
  { id: "mic:polish", group: "mic" },
  // Name and configure the calling agent identity itself (docs/agent-identities.md).
  { id: "identity:self", group: "identity" },
  // Run code on the owner's open pages (eval.ts, lianki-dev), no pairing tap:
  // a site owner's token only (OWNER_SCOPES), at most EVAL_MAX_DAYS.
  { id: "eval", group: "owner" },
  // Report to the live state tree (`lianki progress`, the progress_* MCP
  // tools; docs/state-tree.md): a site owner's token only (OWNER_SCOPES). The
  // hub takes it as the root grant acting as the token's name (the lane).
  { id: "progress", group: "owner" },
  // Read the account's own mic recordings (docs/recordings.md): list, transcripts,
  // audio, a day's archive (scripts/dev/recordings-pull.ts). Never write or delete.
  // A `dev` account's token only (OWNER_SCOPES), at most EVAL_MAX_DAYS.
  { id: "recordings:read", group: "owner" },
  // Mint short-lived child tokens for this token's own subagents
  // (lib/api-token-child.ts, docs/secrets-and-auth.md "Child tokens"): a
  // subset of this token's permissions, never this one, never past its expiry.
  // A `dev` account's token only (OWNER_SCOPES), granted on the token's row
  // (never on the create form), and only while the flag `tokens.child` is on.
  { id: "token:mint-child", group: "owner" },
] as const;

export type ScopeId = (typeof SCOPES)[number]["id"];
export const SCOPE_IDS: readonly ScopeId[] = SCOPES.map((s) => s.id);

/** Never a permission, whatever is sent: a request naming one is refused outright. */
export const FORBIDDEN_SCOPES = ["pair", "grant", "admin", "answer", "owner"] as const;

/**
 * Permissions only an account holding `dev` may give a token (account_permission, read live at
 * creation and at every use). Anyone else is never offered them, and a
 * request naming one is refused as if it did not exist.
 */
export const OWNER_SCOPES: readonly ScopeId[] = [
  "eval",
  "recordings:read",
  "progress",
  "token:mint-child",
];
/** Permissions available during interactive CLI login, after checking identity eligibility. */
export function cliTokenScopes(identities = false): ScopeId[] {
  return SCOPE_IDS.filter(
    (id) => !OWNER_SCOPES.includes(id) && (identities || id !== "identity:self"),
  );
}

/** The permission to mint child tokens: granted on a token's row, never on the create form, never to a child. */
export const MINT_CHILD: ScopeId = "token:mint-child";
/** The flag that makes child tokens exist at all (lib/flags.ts); off, every child reads as unknown. */
export const CHILD_FLAG = "tokens.child";
/** A token holding `eval` or `recordings:read` lives at most this long (owner's decision, 2026-11-07); `progress` alone is not capped. */
export const EVAL_MAX_DAYS = 30;

export function expiryCapped(scope: ScopeId) {
  return scope === "eval" || scope === "recordings:read";
}

/** What a row from before scopes may do. */
export const LEGACY_SCOPES: readonly ScopeId[] = ["study"];
/** New interactive token forms start with chat only; study and owner powers are explicit. */
export const DEFAULT_TOKEN_SCOPES: readonly ScopeId[] = ["chat:read", "chat:write", "chat:ask"];

/** A public approval link contains only the token's hash/id, never its bearer secret. */
export function tokenScopeRequest(
  id: unknown,
  scope: unknown,
): { needScope: ScopeId; requestUrl: string } | null {
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{64}$/.test(id) ||
    typeof scope !== "string" ||
    !(SCOPE_IDS as readonly string[]).includes(scope)
  )
    return null;
  return {
    needScope: scope as ScopeId,
    requestUrl: `https://lianki.com/my/tokens/scopes?token=${id}&scope=${encodeURIComponent(scope)}`,
  };
}

/** Expiry choices on the token page, in days; the page also takes a date. */
export const EXPIRY_DAYS = [7, 30, 90, 365] as const;
export const MAX_EXPIRY_DAYS = 366;
/** The earliest a token may expire: an hour from now. */
export const MIN_EXPIRY_MS = 60 * 60_000;
const DAY = 86_400_000;

/** How often `last_used_at` is written for one token. */
export const LAST_USED_EVERY_MS = 60_000;

/** The longest token name (it is the lane's name in the chat). */
export const MAX_NAME = 40;

/** The public id's short form, for sockets and the audit log. */
export const tagOf = (id: string) => id.slice(0, 16);

/** A token's name: trimmed, one line, no control characters, no 【】, 1–MAX_NAME long. */
export function cleanTokenName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\u3010\u3011]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s && [...s].length <= MAX_NAME ? s : null;
}

/**
 * The scope list as sent: known ids only, at least one, no forbidden one; else
 * null. OWNER_SCOPES count only with `owner` (the caller has checked that the
 * session is a site owner's); otherwise they are unknown.
 */
export function parseScopes(raw: unknown, opts: { owner?: boolean } = {}): ScopeId[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SCOPES.length * 2) return null;
  const out = new Set<ScopeId>();
  for (const s of raw) {
    if (typeof s !== "string") return null;
    if (!(SCOPE_IDS as readonly string[]).includes(s)) return null;
    if (!opts.owner && (OWNER_SCOPES as readonly string[]).includes(s)) return null;
    out.add(s as ScopeId);
  }
  return SCOPE_IDS.filter((s) => out.has(s));
}

/** A stored row's scopes (NULL = legacy); anything unreadable = none. */
export function rowScopes(raw: string | null | undefined): ScopeId[] {
  if (raw === null || raw === undefined) return [...LEGACY_SCOPES];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? SCOPE_IDS.filter((s) => p.includes(s)) : [];
  } catch {
    return [];
  }
}

/**
 * The expiry as sent: `{days}` from EXPIRY_DAYS, or `{date}` (an ISO date or
 * time) between MIN_EXPIRY_MS and MAX_EXPIRY_DAYS from now. A bare date means
 * the end of that day in UTC. Anything else, or none, is null: there is no
 * default.
 */
export function parseExpiry(
  raw: unknown,
  now = Date.now(),
  maxDays = MAX_EXPIRY_DAYS,
): Date | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { days?: unknown; date?: unknown };
  let at: number;
  if (r.days !== undefined) {
    if (!(EXPIRY_DAYS as readonly unknown[]).includes(r.days)) return null;
    at = now + (r.days as number) * DAY;
  } else if (typeof r.date === "string" && r.date.length <= 40) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? `${r.date}T23:59:59.999Z` : r.date;
    at = Date.parse(d);
    if (!Number.isFinite(at)) return null;
  } else return null;
  if (at < now + MIN_EXPIRY_MS || at > now + Math.min(maxDays, MAX_EXPIRY_DAYS) * DAY) return null;
  return new Date(at);
}

/** A new token's secret: lk_ + 64 hex. */
export function newSecret(): string {
  const hex = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `lk_${hex}`;
}

export type TokenOwner = { userId: string; email: string };

export type TokenInfo = {
  /** The token's SHA-256: its public id. */
  id: string;
  name: string;
  /** The account it acts as. */
  email: string;
  scopes: ScopeId[];
  createdAt: string;
  /** null only on rows from before scopes. */
  expiresAt: string | null;
  lastUsedAt: string | null;
  expired: boolean;
  /** A child token's parent (its public id); absent on a token made by hand. */
  parentId?: string;
};

type Row = {
  token_hash: string;
  email: string;
  name: string;
  created_at: string;
  user_id: string | null;
  scopes: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  parent_hash?: string | null;
};

export const isExpired = (expiresAt: string | null, now: number) =>
  expiresAt !== null && !(Date.parse(expiresAt) > now);

const info = (r: Row, now: number): TokenInfo => ({
  id: r.token_hash,
  name: r.name,
  email: r.email,
  scopes: rowScopes(r.scopes),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at,
  expired: isExpired(r.expires_at, now),
  ...(r.parent_hash ? { parentId: r.parent_hash } : {}),
});

/** The rows that are this account's: bound to its id, or (rows from before) its email. */
const MINE = "(user_id = ?1 OR (user_id IS NULL AND email = ?2))";
/** Tokens the account made itself, not an OAuth app's (those are managed by their grant). */
const OWN = "oauth_grant_id IS NULL";

/**
 * SQL for "this row `t` (joined to its account `u`) is not a dead OAuth
 * token": made by hand, or its grant still exists for the same account and the
 * flag mcp.oauth is on. The flag is read from its row, live, so turning it off
 * stops every OAuth token at once; no row reads as the registry default, off
 * (unit/mcp-oauth.test.ts pins that default).
 */
export const OAUTH_LIVE = `(t.oauth_grant_id IS NULL OR (
  EXISTS (SELECT 1 FROM mcp_oauth_grant g WHERE g.id = t.oauth_grant_id AND g.user_id = u.id)
  AND EXISTS (SELECT 1 FROM feature_flags f WHERE f.key = 'mcp.oauth' AND f.enabled = 1)))`;

/** Mint a token for `owner`. The secret is returned once and never stored. */
export async function createToken(
  db: D1Like,
  owner: TokenOwner,
  t: { name: string; scopes: ScopeId[]; expiresAt: Date },
  now = Date.now(),
): Promise<{ token: string; id: string }> {
  const token = newSecret();
  const id = await sha256Hex(token);
  await db
    .prepare(
      `INSERT INTO api_tokens (token_hash, email, name, created_at, user_id, scopes, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      owner.email,
      t.name,
      new Date(now).toISOString(),
      owner.userId,
      JSON.stringify(t.scopes),
      t.expiresAt.toISOString(),
    )
    .run();
  return { token, id };
}

/** This account's tokens, newest first. */
export async function listTokens(db: D1Like, owner: TokenOwner, now = Date.now()) {
  const { results } = await db
    .prepare(`SELECT * FROM api_tokens WHERE ${MINE} AND ${OWN} ORDER BY created_at DESC`)
    .bind(owner.userId, owner.email)
    .all<Row>();
  return results.map((r) => info(r, now));
}

/**
 * Revoke one of this account's tokens by id; another account's is "not found".
 * Its child tokens go with it (`children`): they would already be refused
 * (checkToken needs a live parent), the rows go so nothing is left behind.
 */
export async function revokeToken(
  db: D1Like,
  owner: TokenOwner,
  id: unknown,
): Promise<(TokenInfo & { children: TokenInfo[] }) | null> {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return null;
  const r = await db
    .prepare(`DELETE FROM api_tokens WHERE token_hash = ?3 AND ${MINE} AND ${OWN} RETURNING *`)
    .bind(owner.userId, owner.email, id)
    .first<Row>();
  if (!r) return null;
  const now = Date.now();
  return { ...info(r, now), children: (await deleteChildren(db, id)).map((c) => info(c, now)) };
}

/** Delete every child of the token `parentId` (its revocation, a logout): their rows. */
export async function deleteChildren(db: D1Like, parentId: string): Promise<Row[]> {
  const { results } = await db
    .prepare("DELETE FROM api_tokens WHERE parent_hash = ? RETURNING *")
    .bind(parentId)
    .all<Row>();
  return results;
}

export type ParentCols = {
  parent_hash: string | null;
  p_hash: string | null;
  p_scopes: string | null;
  p_expires: string | null;
  child_flag: number | null;
};

/**
 * The columns that decide whether a child token is alive: its parent (same
 * account, made by hand, not itself a child) and the flag. Read with every
 * check, so a revoked or expired parent, a parent that lost
 * `token:mint-child`, or the flag off ends every child at once: one check
 * path, no sweep.
 */
export const PARENT_COLS = `t.parent_hash, p.token_hash AS p_hash, p.scopes AS p_scopes, p.expires_at AS p_expires,
  (SELECT f.enabled FROM feature_flags f WHERE f.key = '${CHILD_FLAG}') AS child_flag`;
export const PARENT_JOIN = `LEFT JOIN api_tokens p ON p.token_hash = t.parent_hash
  AND p.user_id = u.id AND p.oauth_grant_id IS NULL AND p.parent_hash IS NULL`;

/**
 * A child's effective permissions: its own, but only those its parent still
 * holds; null when the child is dead (no live parent, the parent no longer
 * mints children, the flag off). A token with no parent: its own, unchanged.
 */
export function childScopes(own: ScopeId[], r: ParentCols, now: number): ScopeId[] | null {
  if (!r.parent_hash) return own;
  if (r.child_flag !== 1 || !r.p_hash || r.p_expires === null || isExpired(r.p_expires, now))
    return null;
  const parent = rowScopes(r.p_scopes);
  if (!parent.includes(MINT_CHILD)) return null;
  return own.filter((s) => s !== MINT_CHILD && parent.includes(s));
}

/** Rename only a manually created token owned by this session; credentials and grants stay intact. */
export async function renameToken(
  db: D1Like,
  owner: TokenOwner,
  id: unknown,
  name: string,
  now = Date.now(),
): Promise<TokenInfo | null> {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return null;
  const row = await db
    .prepare(
      `UPDATE api_tokens SET name = ?4 WHERE token_hash = ?3 AND ${MINE} AND ${OWN} AND parent_hash IS NULL RETURNING *`,
    )
    .bind(owner.userId, owner.email, id, name)
    .first<Row>();
  return row ? info(row, now) : null;
}

/**
 * Atomically claim the calling untitled token's name via its identity:self bootstrap.
 * Returns true only once (when name was NULL or empty); permanently closed afterward.
 */
export async function renameSelfToken(db: D1Like, id: string, name: string): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE api_tokens SET name = ?1 WHERE token_hash = ?2 AND (name IS NULL OR name = '') AND ${OWN} AND parent_hash IS NULL RETURNING token_hash`,
    )
    .bind(name, id)
    .first<{ token_hash: string }>();
  return row !== null;
}

/** Read a non-child manual token's name when owned by `owner`, for rename gating. */
export async function ownTokenName(
  db: D1Like,
  owner: TokenOwner,
  id: unknown,
): Promise<{ name: string } | null> {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return null;
  return db
    .prepare(
      `SELECT name FROM api_tokens WHERE token_hash = ?3 AND ${MINE} AND ${OWN} AND parent_hash IS NULL`,
    )
    .bind(owner.userId, owner.email, id)
    .first<{ name: string }>();
}

/** Every token of the account (a sign-out everywhere, the account deleted). Their ids. */
export async function revokeAllTokens(db: D1Like, owner: TokenOwner): Promise<string[]> {
  // Connected OAuth apps end too (docs/mcp-oauth.md); their tokens go below.
  await db.prepare("DELETE FROM mcp_oauth_grant WHERE user_id = ?").bind(owner.userId).run();
  const { results } = await db
    .prepare(`DELETE FROM api_tokens WHERE ${MINE} RETURNING token_hash`)
    .bind(owner.userId, owner.email)
    .all<{ token_hash: string }>();
  return results.map((r) => r.token_hash);
}

/**
 * What a live token may do, asked by the token itself (GET /api/cli-login/token,
 * `lianki mcp` listing only the tools it allows). Null for an unknown or
 * expired token, or one whose account is gone. Read-only: no last_used write.
 */
export async function describeToken(
  db: D1Like,
  token: unknown,
  now = Date.now(),
): Promise<{ id: string; name: string; scopes: ScopeId[]; expiresAt: string | null } | null> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const id = await sha256Hex(token);
  const r = await db
    .prepare(
      `SELECT t.name, t.scopes, t.expires_at, ${PARENT_COLS} FROM api_tokens t JOIN user u ON u.email = t.email
         AND (t.user_id IS NULL OR u.id = t.user_id)
       ${PARENT_JOIN}
       WHERE t.token_hash = ? AND ${OAUTH_LIVE}`,
    )
    .bind(id)
    .first<Pick<Row, "name" | "scopes" | "expires_at"> & ParentCols>();
  if (!r || isExpired(r.expires_at, now)) return null;
  const scopes = childScopes(rowScopes(r.scopes), r, now);
  if (!scopes) return null;
  return { id, name: r.name, scopes, expiresAt: r.expires_at };
}

export type TokenUser = { id: string; email: string; name: string | null; image: string | null };

export type CheckResult =
  | {
      ok: true;
      user: TokenUser;
      id: string;
      name: string;
      scopes: ScopeId[];
      expiresAt: string | null;
      /** A child token's parent (its public id). */
      parentId?: string;
      /** last_used_at was written by this check (the audit logs a use then). */
      touched: boolean;
    }
  | {
      ok: false;
      reason: "malformed" | "unknown" | "expired" | "untitled" | "scope";
      id?: string;
      userId?: string;
      needScope?: ScopeId;
      requestUrl?: string;
    };

/**
 * Is `token` (the secret, or its hash with `byHash`) a live token of a live
 * account, holding `need`? Its account is the `user` row with the token's
 * bound id and email (rows from before: the email); no row, no account.
 */
export async function checkToken(
  db: D1Like,
  token: unknown,
  need: ScopeId,
  now = Date.now(),
  opts: { byHash?: boolean; allowUntitled?: boolean } = {},
): Promise<CheckResult> {
  let id: string;
  if (opts.byHash) {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token))
      return { ok: false, reason: "malformed" };
    id = token;
  } else {
    if (typeof token !== "string" || !TOKEN_RE.test(token))
      return { ok: false, reason: "malformed" };
    id = await sha256Hex(token);
  }
  const r = await db
    .prepare(
      `SELECT t.token_hash, t.name, t.scopes, t.expires_at, t.last_used_at,
              u.id AS uid, u.email AS uemail, u.name AS uname, u.image AS uimage, ${PARENT_COLS}
       FROM api_tokens t JOIN user u ON u.email = t.email
         AND (t.user_id IS NULL OR u.id = t.user_id)
       ${PARENT_JOIN}
       WHERE t.token_hash = ? AND ${OAUTH_LIVE}`,
    )
    .bind(id)
    .first<
      Pick<Row, "token_hash" | "name" | "scopes" | "expires_at" | "last_used_at"> &
        ParentCols & {
          uid: string;
          uemail: string;
          uname: string | null;
          uimage: string | null;
        }
    >();
  if (!r) return { ok: false, reason: "unknown" };
  if (isExpired(r.expires_at, now)) return { ok: false, reason: "expired", id, userId: r.uid };
  // A child with no live parent (or the flag off) is as if it did not exist.
  const scopes = childScopes(rowScopes(r.scopes), r, now);
  if (!scopes) return { ok: false, reason: "unknown" };
  if (!r.name && !opts.allowUntitled) return { ok: false, reason: "untitled", id, userId: r.uid };
  if (!scopes.includes(need))
    return { ok: false, reason: "scope", id, userId: r.uid, ...tokenScopeRequest(id, need)! };
  let touched = false;
  const last = r.last_used_at ? Date.parse(r.last_used_at) : NaN;
  if (!(now - last < LAST_USED_EVERY_MS)) {
    await db
      .prepare("UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?")
      .bind(new Date(now).toISOString(), id)
      .run();
    touched = true;
  }
  return {
    ok: true,
    user: { id: r.uid, email: r.uemail, name: r.uname, image: r.uimage },
    id,
    name: r.name,
    scopes,
    expiresAt: r.expires_at,
    ...(r.parent_hash ? { parentId: r.parent_hash } : {}),
    touched,
  };
}
