/**
 * POST /api/chat/redact (docs/chat-history.md, "Deleting a line"): the
 * signed-in owner of a thread deletes one of its lines, in two steps:
 *
 *   {id, step:"options"}                       → {options, challenge}
 *   {id, step:"verify", challenge, response}   → {ok, ids, pending}
 *
 * Who may: a session, from a lianki.com page (JSON, same origin), that proves
 * the person is there with one of the account's passkeys (Face ID, a
 * fingerprint, a PIN). The browser shows that prompt itself, so code running
 * on his page (an approved eval, any script) can ask for it but not answer it.
 * The challenge is for this account and this line, lasts two minutes and is
 * spent by the first try. Never a Bearer token: no lane, `lianki chat`, MCP or
 * eval token. The thread is the caller's own, decided here and never read from
 * the request, so another account's line answers 404.
 *
 * `pending: true` (status 202): the chat and Li's memory are cleared, the saved
 * history not yet. The hub retries it; this is not reported as done.
 */
import { sameOriginPost } from "./cli-login";
import { REDACT_ID } from "./chat-redact";
import { DISPATCH_THREAD } from "./dev-eval";
import type { AssertionCheck, StoredPasskey } from "./voiceprint-approval";

export type RedactUser = { id: string; dev: boolean };

export type RedactDeps = {
  /** The session's user, or null. */
  who: () => Promise<RedactUser | null>;
  /** lianki-push's /internal/chat-redact over the PUSH binding (null: no binding). */
  push: () => { fetch(url: string, init?: RequestInit): Promise<Response> } | null;
  rp: () => { rpID: string; origins: string[] };
  passkeys: (userId: string) => Promise<StoredPasskey[]>;
  check: AssertionCheck;
  saveCounter: (id: string, counter: number) => Promise<void>;
  /** Keep a challenge for this account and line until `exp` (ms). */
  issue: (challenge: string, userId: string, line: string, exp: number) => Promise<void>;
  /** Spend it: true once, for the same account and line, before it lapses. */
  spend: (challenge: string, userId: string, line: string, now: number) => Promise<boolean>;
  now?: () => number;
};

export const REDACT_CHALLENGE_MS = 120_000;

const json = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { "cache-control": "no-store" } });

const newChallenge = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export async function redactLine(req: Request, deps: RedactDeps): Promise<Response> {
  // Tokens never delete: whatever else the request carries.
  if (req.headers.get("authorization")) return json({ error: "session-only" }, 403);
  if (!sameOriginPost(req)) return json({ error: "same-origin-only" }, 403);
  const user = await deps.who();
  if (!user) return json({ error: "not-found" }, 404);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = body?.id;
  if (typeof id !== "string" || !REDACT_ID.test(id)) return json({ error: "bad-id" }, 400);
  const push = deps.push();
  if (!push) return json({ error: "hub-unavailable" }, 503);
  const now = (deps.now ?? Date.now)();
  const rp = deps.rp();
  const keys = await deps.passkeys(user.id);
  if (!keys.length) return json({ error: "no-passkey" }, 409);
  const transports = (k: StoredPasskey) =>
    k.transports ? { transports: k.transports.split(",") } : {};

  if (body!.step === "options") {
    const challenge = newChallenge();
    await deps.issue(challenge, user.id, id, now + REDACT_CHALLENGE_MS);
    return json({
      challenge,
      options: {
        challenge,
        rpId: rp.rpID,
        timeout: 60_000,
        userVerification: "required",
        allowCredentials: keys.map((k) => ({
          id: k.credentialID,
          type: "public-key",
          ...transports(k),
        })),
      },
    });
  }
  if (body!.step !== "verify") return json({ error: "bad-step" }, 400);
  const { challenge, response } = body as { challenge?: unknown; response?: { id?: unknown } };
  if (typeof challenge !== "string" || !challenge || challenge.length > 128)
    return json({ error: "bad-challenge" }, 400);
  const refused = () => json({ error: "not-confirmed" }, 401);
  const pk = keys.find((k) => k.credentialID === response?.id);
  // Spent by the first try, good or bad: a replay finds nothing.
  if (!(await deps.spend(challenge, user.id, id, now)) || !pk) return refused();
  const r = await deps
    .check({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      credential: {
        id: pk.credentialID,
        publicKey: pk.publicKey,
        counter: pk.counter,
        ...transports(pk),
      },
    })
    .catch(() => null);
  if (!r?.verified || !r.userVerified) return refused();
  await deps.saveCounter(pk.id, r.newCounter);

  const thread = user.dev ? DISPATCH_THREAD : user.id;
  const res = await push.fetch("https://lianki-push/internal/chat-redact", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ thread, id, actor: user.id }),
  });
  if (res.status === 404) return json({ error: "not-found" }, 404);
  const out = (await res.json().catch(() => null)) as {
    ok?: unknown;
    ids?: string[];
    pending?: unknown;
  } | null;
  // Done only when the hub says so in full: an answer it cannot read is not a deletion.
  if (!res.ok || out?.ok !== true || typeof out.pending !== "boolean")
    return json({ error: "not-deleted" }, 502);
  return json({ ok: true, ids: out.ids ?? [id], pending: out.pending }, out.pending ? 202 : 200);
}
