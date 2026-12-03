/**
 * /api/token: the signed-in account's API tokens (lib/api-tokens.ts), for the
 * API Tokens section of /preferences. A browser session only: a token can
 * never list, make or revoke tokens (the route reads the session, never an
 * Authorization header).
 *
 *   GET                                  → {account, scopes, expiryDays, maxExpiryDays, tokens}
 *   POST   {name, scopes, expiry}        → {token, id, …}  the secret, this once
 *   PATCH  {id, name}                   → {ok, id, name}  same secret and permissions
 *   DELETE {id}                          → {ok}            one click on the page
 *
 * `expiry` is {days} (EXPIRY_DAYS) or {date}; there is no default. Writes are
 * JSON from this origin (a cross-site form cannot send JSON; a cross-site
 * fetch carries its own Origin), and each is in the security audit log.
 *
 * `eval` (OWNER_SCOPES) is listed and accepted only when the session's account
 * holds the `dev` permission, read now (`siteOwner`), and only with an expiry of at most
 * EVAL_MAX_DAYS. For anyone else it does not exist: the same 400 as any
 * unknown permission.
 */
import type { D1Like } from "@/lib/d1/types";
import {
  EVAL_MAX_DAYS,
  EXPIRY_DAYS,
  FORBIDDEN_SCOPES,
  MAX_EXPIRY_DAYS,
  MINT_CHILD,
  OWNER_SCOPES,
  SCOPES,
  type TokenOwner,
  cleanTokenName,
  createToken,
  listTokens,
  ownTokenName,
  parseExpiry,
  parseScopes,
  revokeToken,
  renameToken,
  tagOf,
} from "@/lib/api-tokens";
import { type AuditDb, audit } from "@/lib/security/audit-log";
import { auditChildRevoke } from "@/lib/api-token-child";

export type TokenApiDeps = {
  /** The session's account, or null for a guest. */
  who: () => Promise<TokenOwner | null>;
  db: () => D1Like & AuditDb;
  /** Does this account hold `dev` now (lib/permissions.ts)? Only then is `eval` offered or accepted. Absent: no. */
  siteOwner?: (userId: string) => Promise<boolean>;
  /** Allow creating/renaming untitled identity tokens and `identity:self` (`chat.agent-identities` + owner). */
  allowUntitled?: (userId: string) => Promise<boolean>;
  /** Revoked tokens' listening sockets close (lib/push-chat-tokens.ts). */
  revoked: (ids: string[]) => Promise<void>;
  /** The flag `tokens.child`, read now: the page then offers the "may mint child tokens" switch. Absent: off. */
  childTokens?: () => Promise<boolean>;
  /** At most this many live tokens per account. */
  maxTokens?: number;
  now?: () => number;
};

export const MAX_TOKENS = 50;
const NO_STORE = { "cache-control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** JSON from this origin (or a non-browser client, which sends no Origin). */
export function jsonWrite(req: Request): boolean {
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return false;
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  return origin === null || origin === new URL(req.url).origin;
}

export async function tokenApi(req: Request, deps: TokenApiDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  const owner = await deps.who();
  if (!owner) return json({ error: "Sign in" }, 401);
  const db = deps.db();

  const isOwner = async () => (deps.siteOwner ? deps.siteOwner(owner.userId) : false);
  const untitledAllowed = async () =>
    deps.allowUntitled ? deps.allowUntitled(owner.userId) : false;
  if (req.method === "GET") {
    const [site, untitledOk] = await Promise.all([isOwner(), untitledAllowed()]);
    // `token:mint-child` is never on the create form: it is switched on a token's row.
    const offered = SCOPES.filter(
      (s) =>
        s.id !== MINT_CHILD &&
        (site || !OWNER_SCOPES.includes(s.id)) &&
        (untitledOk || s.id !== "identity:self"),
    );
    const child = site && deps.childTokens ? await deps.childTokens().catch(() => false) : false;
    return json({
      account: owner.email,
      scopes: offered,
      expiryDays: EXPIRY_DAYS,
      maxExpiryDays: MAX_EXPIRY_DAYS,
      ...(site ? { evalMaxDays: EVAL_MAX_DAYS } : {}),
      ...(child ? { childTokens: true } : {}),
      tokens: await listTokens(db, owner, now),
    });
  }

  if (req.method !== "POST" && req.method !== "DELETE" && req.method !== "PATCH")
    return json({ error: "Method" }, 405);
  if (!jsonWrite(req)) return json({ error: "Forbidden" }, 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return json({ error: "Expected JSON" }, 400);

  if (req.method === "PATCH") {
    if (Array.isArray(body) || Object.keys(body).some((key) => key !== "id" && key !== "name"))
      return json({ error: "Only id and name may be changed" }, 400);
    const name = cleanTokenName(body.name);
    if (!name) return json({ error: "name: 1–40 characters" }, 400);
    const current = await ownTokenName(db, owner, body.id);
    if (!current) return json({ error: "Not found" }, 404);
    if (!current.name && !(await untitledAllowed())) return json({ error: "Not available" }, 403);
    const renamed = await renameToken(db, owner, body.id, name, now);
    if (!renamed) return json({ error: "Not found" }, 404);
    await audit(
      db,
      { kind: "api-token.rename", actor: owner.userId, subject: tagOf(renamed.id), detail: name },
      now,
    );
    return json({ ok: true, id: renamed.id, name: renamed.name });
  }

  if (req.method === "DELETE") {
    const gone = await revokeToken(db, owner, body.id);
    if (!gone) return json({ error: "Not found" }, 404);
    if (gone.parentId) await auditChildRevoke(db, owner.userId, gone, "by owner", now);
    else
      await audit(db, {
        kind: "api-token.revoke",
        actor: owner.userId,
        subject: tagOf(gone.id),
        detail: `${gone.name} [${gone.scopes.join(" ")}]`,
      });
    // Its children went with it (revokeToken): each one in the log, each socket closed.
    for (const c of gone.children)
      await auditChildRevoke(db, owner.userId, c, `with parent ${tagOf(gone.id)}`, now);
    await deps.revoked([gone.id, ...gone.children.map((c) => c.id)]);
    return json({ ok: true, children: gone.children.length });
  }

  const wantsIdentity =
    body.untitled === true || (Array.isArray(body.scopes) && body.scopes.includes("identity:self"));
  const untitledOk = wantsIdentity ? await untitledAllowed() : false;
  if (wantsIdentity && !untitledOk) return json({ error: "Not available" }, 403);
  const untitled = body.untitled === true && untitledOk;
  const name = untitled ? "" : cleanTokenName(body.name);
  if (name === null) return json({ error: "name: 1–40 characters" }, 400);
  if (
    Array.isArray(body.scopes) &&
    body.scopes.some(
      (s) => (FORBIDDEN_SCOPES as readonly unknown[]).includes(s) || s === MINT_CHILD,
    )
  )
    return json({ error: "scopes: that permission does not exist for tokens" }, 400);
  // An owner-only permission asks for the `dev` grant first; for anyone else it does not exist.
  const wantsOwner =
    Array.isArray(body.scopes) &&
    body.scopes.some((s) => (OWNER_SCOPES as readonly unknown[]).includes(s));
  if (wantsOwner && !(await isOwner()))
    return json({ error: "scopes: that permission does not exist for tokens" }, 400);
  const scopes = parseScopes(body.scopes, { owner: wantsOwner });
  if (!scopes) return json({ error: "scopes: pick at least one permission" }, 400);
  const expiresAt = parseExpiry(body.expiry, now);
  if (!expiresAt)
    return json({ error: `expiry: pick a duration or a date up to ${MAX_EXPIRY_DAYS} days` }, 400);
  const capped =
    Array.isArray(body.scopes) && body.scopes.some((x) => x === "eval" || x === "recordings:read");
  if (capped && expiresAt.getTime() > now + EVAL_MAX_DAYS * 86_400_000)
    return json(
      {
        error: `expiry: a token with an owner permission (eval, recordings:read) lasts at most ${EVAL_MAX_DAYS} days`,
      },
      400,
    );
  const live = (await listTokens(db, owner, now)).filter((t) => !t.expired).length;
  if (live >= (deps.maxTokens ?? MAX_TOKENS))
    return json({ error: "Too many tokens: revoke one first" }, 409);
  const { token, id } = await createToken(db, owner, { name, scopes, expiresAt }, now);
  await audit(
    db,
    {
      kind: "api-token.create",
      actor: owner.userId,
      subject: tagOf(id),
      detail: `${name} [${scopes.join(" ")}] until ${expiresAt.toISOString()}`,
    },
    now,
  );
  // The secret, this once. The page shows it and forgets it.
  return json({
    token,
    id,
    name,
    scopes,
    expiresAt: expiresAt.toISOString(),
    account: owner.email,
  });
}
