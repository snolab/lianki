import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { authUserOrNull } from "@/app/signInEmail";
import { redactLine } from "@/lib/chat-redact-api";
import { issueRedactChallenge, spendRedactChallenge } from "@/lib/chat-redact-challenge";
import { dbBackend, getD1 } from "@/lib/d1";
import { passkeyRelyingParty } from "@/lib/passkey";
import { isDev } from "@/lib/permissions";
import type { StoredPasskey } from "@/lib/voiceprint-approval";

/**
 * Delete one chat line of the caller's own thread (lib/chat-redact-api.ts;
 * docs/chat-history.md, "Deleting a line"). A session from a lianki.com page
 * and a fresh passkey check only; never a token.
 */
export const dynamic = "force-dynamic";

type Fetcher = { fetch(url: string, init?: RequestInit): Promise<Response> };

/** lianki-push over the PUSH binding; null off the Worker or off D1 (nothing could be cleared). */
function push(): Fetcher | null {
  if (dbBackend() !== "d1") return null;
  try {
    const { env } = getCloudflareContext();
    return (env as unknown as { PUSH?: Fetcher }).PUSH ?? null;
  } catch {
    return null;
  }
}

/** better-auth keeps the COSE key base64-encoded (@better-auth/passkey). */
const keyBytes = (s: string) => {
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(p + "=".repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

export const POST = (req: Request) =>
  redactLine(req, {
    who: async () => {
      const u = await authUserOrNull();
      return u?.id && u.email ? { id: u.id, dev: isDev(u.email) } : null;
    },
    push,
    rp: () => {
      const env = process.env.NODE_ENV;
      const rp = passkeyRelyingParty(
        process.env.BETTER_AUTH_BASE_URL ?? process.env.BETTER_AUTH_URL ?? process.env.NEXTAUTH_URL,
        env !== "development" && env !== "test",
      );
      return { rpID: rp.rpID, origins: rp.origin ?? [new URL(req.url).origin] };
    },
    passkeys: async (userId) =>
      (
        await getD1()
          .prepare(
            "SELECT id, credentialID, publicKey, counter, transports FROM passkey WHERE userId = ?",
          )
          .bind(userId)
          .all<StoredPasskey>()
      ).results,
    check: async (a) => {
      const r = await verifyAuthenticationResponse({
        response: a.response as Parameters<typeof verifyAuthenticationResponse>[0]["response"],
        expectedChallenge: a.expectedChallenge,
        expectedOrigin: a.expectedOrigin,
        expectedRPID: a.expectedRPID,
        credential: {
          id: a.credential.id,
          publicKey: keyBytes(a.credential.publicKey),
          counter: a.credential.counter,
          transports: a.credential.transports as never,
        },
        requireUserVerification: true,
      });
      return {
        verified: r.verified,
        userVerified: r.authenticationInfo.userVerified,
        newCounter: r.authenticationInfo.newCounter,
      };
    },
    saveCounter: async (id, counter) => {
      await getD1().prepare("UPDATE passkey SET counter = ? WHERE id = ?").bind(counter, id).run();
    },
    issue: (c, user, line, exp) => issueRedactChallenge(getD1(), c, user, line, exp),
    spend: (c, user, line, now) => spendRedactChallenge(getD1(), c, user, line, now),
  });
