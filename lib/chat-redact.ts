/**
 * Deleting a chat line (docs/chat-history.md, "Deleting a line"): the thread's
 * owner takes one line back, for example a secret pasted by mistake. The line
 * stays in its place, so the thread still reads in order, but only the
 * placeholder is left of it: its text, `raw`, edits, merged parts, attachments,
 * audio, page context and screen text all go. The same happens to every copy
 * the hub keeps (its storage ring, the D1 history, Li's frozen window).
 *
 * Pure, no imports but types, so lianki-push bundles it (workers/push/src/debug.ts).
 */
import type { ChatMessage } from "../packages/debug-chat/src/wire";
import type { PartnerWindow } from "./partner-window";

/**
 * What a deleted line reads, as stored (the hub, D1, Li's window). A page shows
 * its own word for it (the `lineRedacted` strings); this is the fallback.
 */
export const REDACTED_TEXT = "(deleted)";

/** The audit kind of a deletion (lib/security/audit-log.ts): who, which id, when; never the text. */
export const REDACT_AUDIT_KIND = "chat.redact";

/**
 * A deletion D1 has not confirmed yet, as the hub keeps it (`redact:<thread>:<id>`):
 * ids only, never a word. The hub's alarm retries it until D1 says it is done.
 */
export type PendingRedact = {
  thread: string;
  id: string;
  ids: string[];
  actor: string;
  at: number;
  tries: number;
  next: number;
};
export const REDACT_PENDING = "redact:";
export const pendingRedactKey = (thread: string, id: string) => `${REDACT_PENDING}${thread}:${id}`;
/** The wait before a retry: 30 s, doubling to an hour, and never giving up. */
export const redactRetryMs = (tries: number) =>
  Math.min(30_000 * 2 ** Math.min(tries, 10), 3_600_000);

/** A line id as the hub mints and the pages send them. */
export const REDACT_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * The fields of a line that survive a deletion: who and when (so the line keeps
 * its avatar and place), never anything it said. `collapsedInto` stays so a
 * deleted line inside a merged passage stays hidden under it.
 */
const KEEP = [
  "seq",
  "id",
  "from",
  "label",
  "at",
  "thread",
  "sender",
  "via",
  "tokenLane",
  "tok",
  "avatar",
  "client",
  "taskPath",
  "agentId",
  "to",
  "lane",
  "collapsedInto",
] as const satisfies readonly (keyof ChatMessage)[];

/** A line with everything it said taken out: the placeholder and the `redacted` mark. */
export function redactMessage<M extends ChatMessage>(m: M, at: number): ChatMessage {
  const out: Record<string, unknown> = {};
  for (const k of KEEP) if (m[k] !== undefined) out[k] = m[k];
  return {
    ...(out as Pick<ChatMessage, "id" | "from" | "label" | "at">),
    text: REDACTED_TEXT,
    redacted: { at },
  };
}

/**
 * Every text the line has carried: what it reads, what was first heard, each
 * merged part, what it read before a merge. These are what must leave the
 * other copies (Li's window, echoes).
 */
export function lineTexts(m: ChatMessage): string[] {
  const all = [
    m.text,
    m.raw,
    m.premerge?.text,
    m.premerge?.raw,
    ...(m.parts ?? []).map((p) => p.text),
    m.recheck && typeof (m.recheck as { text?: unknown }).text === "string"
      ? (m.recheck as { text: string }).text
      : undefined,
  ];
  return [...new Set(all.filter((t): t is string => typeof t === "string" && !!t.trim()))];
}

/** The first characters an edit entry quotes (partner-window.ts editEntry). */
const HEAD = 60;

/** A text this short is matched whole: "ok" inside another line is not a copy of it. */
const SHORT = 4;

/**
 * Li's frozen window (lib/partner-window.ts) without these lines: each item that
 * holds any of their texts (as sent, attributed, or quoted in an edit entry)
 * reads the placeholder instead, and so does each remembered text (`seen`),
 * whichever line it is kept under. Those lines are `gone`: never taken in
 * again, so another line quoting the words does not bring them back to Li.
 * One cache miss; nothing else moves.
 */
export function redactWindow(
  w: PartnerWindow,
  ids: readonly string[],
  texts: readonly string[],
  placeholder: string = REDACTED_TEXT,
): PartnerWindow {
  const needles = [
    ...new Set(
      [...texts, ...ids.flatMap((id) => w.seen[id] ?? [])]
        .filter((t) => t.trim() && t !== placeholder)
        .flatMap((t) => (t.length > HEAD ? [t, t.slice(0, HEAD)] : [t])),
    ),
  ];
  const hit = (text: string) =>
    needles.some((n) => (n.length < SHORT ? text === n : text.includes(n)));
  const seen = Object.entries(w.seen).map(
    ([id, text]) => [id, ids.includes(id) || hit(text) ? placeholder : text] as const,
  );
  const gone = new Set([
    ...(w.gone ?? []),
    ...ids,
    ...seen.filter(([, text]) => text === placeholder).map(([id]) => id),
  ]);
  return {
    ...w,
    items: w.items.map((it) => (hit(it.text) ? { ...it, text: placeholder } : it)),
    seen: Object.fromEntries(seen),
    gone: [...gone],
  };
}

/** Does any copy of these texts remain in the window? (tests, and the hub's own check) */
export function windowHolds(w: PartnerWindow, texts: readonly string[]): boolean {
  const blob = JSON.stringify(w);
  return texts.some(
    (t) => t.trim() && t !== REDACTED_TEXT && blob.includes(JSON.stringify(t).slice(1, -1)),
  );
}
