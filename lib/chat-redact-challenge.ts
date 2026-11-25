/**
 * The one-time passkey challenge of a deletion (lib/chat-redact-api.ts), kept
 * in better-auth's `verification` table (it clears lapsed rows itself). A row
 * names the account and the line, so a confirmation given for one line can
 * never delete another.
 */
type Stmt = {
  bind(...v: unknown[]): Stmt;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
};
export type ChallengeDb = { prepare(sql: string): Stmt };

const rowId = (challenge: string) => `chat-redact:${challenge}`;
const forLine = (userId: string, line: string) => `chat-redact:${userId}:${line}`;

export async function issueRedactChallenge(
  db: ChallengeDb,
  challenge: string,
  userId: string,
  line: string,
  exp: number,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(rowId(challenge), forLine(userId, line), "issued", new Date(exp).toISOString(), now, now)
    .run();
}

/** Deletes the row and says whether there was one: true once, however many ask at a time. */
export async function spendRedactChallenge(
  db: ChallengeDb,
  challenge: string,
  userId: string,
  line: string,
  now: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      "DELETE FROM verification WHERE id = ? AND identifier = ? AND expiresAt > ? RETURNING id",
    )
    .bind(rowId(challenge), forLine(userId, line), new Date(now).toISOString())
    .first<{ id: string }>();
  return !!row;
}
