/**
 * Review focus: "only show me piano cards, on this device, for now".
 *
 * Deliberately NOT an account preference. Everything in the `preferences` table
 * follows you to every device, and a mood — wanting only piano videos this
 * afternoon — is the opposite of that. So focus lives in two per-device places:
 *
 * - `GM_setValue("lk:focus")` in the userscript, which is what actually picks
 *   cards while you are on youtube.com
 * - `localStorage["lk:focus"]` on lianki.com, so the site can read and set it
 *
 * The site cannot write GM storage directly, so it writes localStorage and the
 * userscript copies it across next time it runs on lianki.com — the same
 * hand-off `lib/local-purge.ts` already uses for deletions.
 *
 * Pure and dependency-free: the userscript, the site and the server all need
 * the same matching rule, and three implementations would drift.
 */

export const FOCUS_KEY = "lk:focus";

export type Focus = {
  /** What to match, as plain text. Matched against url and title. */
  query: string;
  /** Epoch ms after which the focus lapses, or null to keep until cleared. */
  until: number | null;
};

/**
 * Default lifetime for a focus set without an explicit one.
 *
 * A mood should expire on its own. Four hours covers an afternoon and is short
 * enough that a forgotten filter does not quietly hide your reviews for a week
 * — which would look exactly like "Lianki stopped giving me cards".
 */
export const DEFAULT_FOCUS_HOURS = 4;

/** Parse stored JSON into a focus, treating junk and lapsed values as unset. */
export function parseFocus(raw: string | null | undefined, now = Date.now()): Focus | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Focus>;
    const query = typeof v?.query === "string" ? v.query.trim().slice(0, MAX_FOCUS_QUERY) : "";
    if (!query) return null;
    const until = typeof v.until === "number" && Number.isFinite(v.until) ? v.until : null;
    if (until !== null && until <= now) return null;
    return { query, until };
  } catch {
    return null;
  }
}

export function serializeFocus(focus: Focus): string {
  return JSON.stringify({ query: focus.query, until: focus.until });
}

/** A focus starting now, lapsing after `hours` (null = until cleared). */
export function makeFocus(
  query: string,
  hours: number | null = DEFAULT_FOCUS_HOURS,
  now = Date.now(),
): Focus | null {
  const q = query.trim();
  if (!q) return null;
  return { query: q, until: hours === null ? null : now + hours * 3_600_000 };
}

/** Regex-escape, so a query like `c++` or `a.b` matches literally. */
export function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match a card.
 *
 * Case-insensitive, and every whitespace-separated term must appear somewhere
 * in the url or the title — "piano jazz" means both, which is what people
 * expect from a search box. Matching the url as well as the title is what
 * makes `youtube.com` or a channel slug work as a filter.
 */
export function focusMatches(
  focus: Focus | null,
  card: { url?: string | null; title?: string | null },
): boolean {
  if (!focus) return true;
  const hay = `${card.url ?? ""} ${card.title ?? ""}`.toLowerCase();
  return focus.query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => hay.includes(term));
}

/**
 * The focus as a regex for the server query.
 *
 * Multi-term focus uses a lookahead per term so the server keeps the same
 * all-terms-must-match rule as the client; a plain alternation would quietly
 * become "any term", and then the cloud's next card would disagree with the
 * local one.
 */
/** Longest query kept: a focus is a few words, and the server runs it on every due card. */
export const MAX_FOCUS_QUERY = 200;

export function focusRegex(focus: Focus): RegExp {
  const terms = focus.query.split(/\s+/).filter(Boolean).map(escapeForRegex);
  // Anchored: unanchored, a miss retries every lookahead from every position
  // (terms × length²); from ^ it is terms × length, once.
  return new RegExp(`^${terms.map((t) => `(?=[\\s\\S]*${t})`).join("")}`, "i");
}

/** Short human description, for the dialog chip and the settings row. */
/** The words describeFocus uses; English by default, the userscript passes its locale's. */
export type FocusWords = { off: string; untilCleared: string; minsLeft: string; hoursLeft: string };
const EN_FOCUS_WORDS: FocusWords = {
  off: "off",
  untilCleared: "until cleared",
  minsLeft: "{n}m left",
  hoursLeft: "{n}h left",
};

export function describeFocus(
  focus: Focus | null,
  now = Date.now(),
  words: FocusWords = EN_FOCUS_WORDS,
): string {
  if (!focus) return words.off;
  if (focus.until === null) return `${focus.query} · ${words.untilCleared}`;
  const mins = Math.max(0, Math.round((focus.until - now) / 60_000));
  const n = (w: string, v: number) => w.replace("{n}", String(v));
  if (mins < 60) return `${focus.query} · ${n(words.minsLeft, mins)}`;
  return `${focus.query} · ${n(words.hoursLeft, Math.round(mins / 60))}`;
}
