// HLC, compareHLC, newServerHLC and RATING_MAP moved to @lianki/core (framework
// neutral). Re-exported here for back-compat with existing `@/app/fsrs-helpers`
// imports. The Mongo-specific `buildNextDueQuery` stays here — it's only used by
// the Next/Mongo fsrs handler.
export { compareHLC, newServerHLC, RATING_MAP, type HLC } from "@lianki/core";

/**
 * Build a MongoDB query for the next due card.
 * @param excludeDomains - comma-separated domain list from query params
 * @param excludeUrl - URL of the just-reviewed card to exclude from results
 */
// The order used to pick the NEXT card is no longer a constant: it is the
// per-user `reviewOrder` preference, resolved once per request by dueSort() in
// app/fsrs.ts and mapped by reviewOrderMongo/reviewOrderSql. What everyone who
// never chooses gets — and why — is documented on DEFAULT_REVIEW_ORDER in
// packages/core/src/preferences.ts.
//
// Listing endpoints (`/all`, the list page, the debug dump) keep their own
// ascending order — they show everything, so the head of the list is cosmetic.

/**
 * Narrow a next-due query to one origin (scheme + host + port, exactly).
 *
 * Layered on as a sibling `$regex` rather than an `$and`, because the D1 shim
 * only understands the flat `url: {…}` shape — and it must be taught this
 * operator too, or it would silently ignore the constraint and return the
 * whole deck. See `urlMatches` in fsrsNotesD1Collection.ts.
 *
 * Anchored at the start and terminated by `/`, so `https://a.com` cannot match
 * `https://a.com.evil.test/` and `http://` cannot match `https://`.
 */
export function sameOriginQuery(query: any, origin: string) {
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { ...query, url: { ...query.url, $regex: new RegExp(`^${escaped}/`) } };
}

/**
 * Urls containing any of these strings. They come from the query, and are text
 * the user typed (a domain or a url, never a pattern; the userscript leaves its
 * regex rules out), so every regex character is literal: a `+` matches a `+`, a
 * stray `(` can't fail the request, and nobody gets to run a slow pattern on the
 * Worker.
 */
export function excludeDomainsRegExp(excludeDomains: string[]): RegExp {
  return new RegExp(excludeDomains.map((d) => d.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("|"));
}

export function buildNextDueQuery(
  excludeDomains: string[],
  excludeUrl?: string,
  /**
   * Review focus: one regex per word, each to be found in the url or the
   * title (focusTermRegexes). Per-device, so it arrives as a request parameter
   * rather than from stored preferences — see @lianki/core/reviewFocus.
   */
  include?: RegExp[],
) {
  const query: any = {
    "card.due": { $lte: new Date() },
    url: { $exists: true, $ne: null },
  };
  if (excludeUrl) {
    query.url = { ...query.url, $nin: [excludeUrl] };
  }
  if (excludeDomains.length > 0) {
    query.url = {
      ...query.url,
      $not: excludeDomainsRegExp(excludeDomains),
    };
  }
  if (include?.length) {
    // Every word, each in the url or the title — the rule focusMatches applies
    // locally. Both backends must honour it: Mongo natively, the D1 shim
    // through applyQuery. Matching the title is the point — "piano" lives
    // there far more often than in a youtube url.
    query.$and = include.map((re) => ({
      $or: [{ url: { $regex: re } }, { title: { $regex: re } }],
    }));
  }
  return query;
}
