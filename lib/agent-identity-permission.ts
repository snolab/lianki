import { holdsSql } from "./account-permission";
import type { D1Like } from "./d1/types";

/** ?1 is the account id. A missing rollout row is off. Also used at the scope write. */
export const IDENTITY_ELIGIBLE = `EXISTS (SELECT 1 FROM feature_flags
  WHERE key = 'chat.agent-identities' AND enabled = 1) AND ${holdsSql("?1", "dev")}`;

export async function agentIdentitiesAllowed(db: D1Like, userId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS allowed WHERE ${IDENTITY_ELIGIBLE}`)
    .bind(userId)
    .first<{ allowed: number }>()
    .catch(() => null);
  return row?.allowed === 1;
}
