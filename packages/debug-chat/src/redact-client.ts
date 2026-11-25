/**
 * "Delete this line" from a lianki.com page (lib/chat-redact-api.ts): ask for a
 * challenge, let the browser ask for his passkey, then delete. What it returns
 * is what really happened, for the page to show: never "done" while a copy is left.
 */
import { getAssertion } from "./webauthn";

export const REDACT_PATH = "/api/chat/redact";

export type RedactOutcome =
  /** Every copy is cleared. */
  | "done"
  /** The chat is cleared, the saved history not yet: the hub keeps trying. */
  | "pending"
  /** He closed the passkey prompt (or it timed out): nothing changed. */
  | "cancelled"
  /** The account has no passkey to confirm with: nothing changed. */
  | "no-passkey"
  | "failed";

export async function redactWithPasskey(
  id: string,
  d: { fetch?: typeof fetch; creds?: Pick<CredentialsContainer, "get"> } = {},
): Promise<RedactOutcome> {
  const post = async (body: object) => {
    const res = await (d.fetch ?? fetch)(REDACT_PATH, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, j: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
  try {
    const o = await post({ id, step: "options" });
    if (!o.ok) return o.j.error === "no-passkey" ? "no-passkey" : "failed";
    let response: Record<string, unknown>;
    try {
      response = await getAssertion(
        o.j.options as Parameters<typeof getAssertion>[0],
        d.creds ?? navigator.credentials,
      );
    } catch {
      return "cancelled";
    }
    const r = await post({ id, step: "verify", challenge: o.j.challenge, response });
    if (!r.ok || r.j.ok !== true) return "failed";
    return r.j.pending === false ? "done" : "pending";
  } catch {
    return "failed";
  }
}
