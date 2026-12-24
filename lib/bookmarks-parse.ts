export interface ParsedBookmark {
  url: string;
  normalizedUrl: string;
  title: string;
  domain: string;
  /** Unix timestamp in milliseconds, or null if ADD_DATE was missing/invalid. */
  addedAt: number | null;
  year: number | null;
}

export interface DomainStat {
  domain: string;
  count: number;
  /** Percentage of total bookmarks, rounded to 1 decimal place (0-100). */
  percent: number;
}

export interface OldestBookmark {
  title: string;
  url: string;
  year: number;
  addedAt: number;
}

export interface BookmarkStats {
  total: number;
  dustyCount: number;
  oldest: OldestBookmark | null;
  topDomains: DomainStat[];
  bookmarks: ParsedBookmark[];
}

export interface PickDustyOptions {
  excludeUrls?: Iterable<string>;
  nowMs?: number;
  /** Deterministic seed for reproducible tests; defaults to Math.random(). */
  seed?: number;
}

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const MIN_VALID_MS = Date.UTC(1990, 0, 1);

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
]);

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

function normalizeBookmarkUrl(rawUrl: string): {
  url: string;
  normalizedUrl: string;
  domain: string;
} | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const domain = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!domain) return null;

  const norm = new URL(parsed.toString());
  norm.hash = "";
  norm.hostname = norm.hostname.toLowerCase();
  for (const key of [...norm.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
      norm.searchParams.delete(key);
    }
  }
  if (norm.pathname.length > 1 && norm.pathname.endsWith("/")) {
    norm.pathname = norm.pathname.slice(0, -1);
  }

  return {
    url: parsed.toString(),
    normalizedUrl: norm.toString(),
    domain,
  };
}

function parseAddDate(raw: string | undefined, nowMs: number): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Standard Netscape bookmarks.html uses unix seconds; some tools emit ms.
  const ms = num > 1e12 ? num : num * 1000;
  const maxValidMs = nowMs + ONE_YEAR_MS;
  if (ms < MIN_VALID_MS || ms > maxValidMs) return null;
  return ms;
}

function extractAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = re.exec(attrs);
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3];
}

/**
 * Parses a standard Netscape `bookmarks.html` export (Chrome, Safari, Firefox,
 * Edge, Arc) purely in memory with zero DOM dependency.
 */
export function parseBookmarksHtml(html: string, nowMs = Date.now()): BookmarkStats {
  const byNormalized = new Map<string, ParsedBookmark>();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = match[1] ?? "";
    const rawHref = extractAttr(attrs, "HREF");
    if (!rawHref) continue;

    const href = decodeHtmlEntities(rawHref);
    const normalized = normalizeBookmarkUrl(href);
    if (!normalized) continue;

    const rawAddDate = extractAttr(attrs, "ADD_DATE");
    const addedAt = parseAddDate(rawAddDate, nowMs);
    const year = addedAt !== null ? new Date(addedAt).getUTCFullYear() : null;

    const rawTitle = (match[2] ?? "").replace(/<[^>]+>/g, "").trim();
    const title = decodeHtmlEntities(rawTitle).replace(/\s+/g, " ").trim() || normalized.domain;

    const existing = byNormalized.get(normalized.normalizedUrl);
    if (!existing) {
      byNormalized.set(normalized.normalizedUrl, {
        url: normalized.url,
        normalizedUrl: normalized.normalizedUrl,
        title,
        domain: normalized.domain,
        addedAt,
        year,
      });
    } else {
      // Keep the earliest valid timestamp and prefer a real title over domain fallback.
      const earlierAddedAt =
        existing.addedAt === null
          ? addedAt
          : addedAt === null
            ? existing.addedAt
            : Math.min(existing.addedAt, addedAt);
      const betterTitle =
        existing.title === existing.domain && title !== normalized.domain ? title : existing.title;
      byNormalized.set(normalized.normalizedUrl, {
        ...existing,
        title: betterTitle,
        addedAt: earlierAddedAt,
        year: earlierAddedAt !== null ? new Date(earlierAddedAt).getUTCFullYear() : null,
      });
    }
  }

  const bookmarks = [...byNormalized.values()];
  const total = bookmarks.length;
  const dustyCutoff = nowMs - ONE_YEAR_MS;

  let dustyCount = 0;
  let oldest: OldestBookmark | null = null;
  const domainCounts = new Map<string, number>();

  for (const b of bookmarks) {
    if (b.addedAt === null || b.addedAt <= dustyCutoff) {
      dustyCount++;
    }
    if (b.addedAt !== null && b.year !== null) {
      if (!oldest || b.addedAt < oldest.addedAt) {
        oldest = {
          title: b.title,
          url: b.url,
          year: b.year,
          addedAt: b.addedAt,
        };
      }
    }
    domainCounts.set(b.domain, (domainCounts.get(b.domain) ?? 0) + 1);
  }

  const topDomains: DomainStat[] = [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([domain, count]) => ({
      domain,
      count,
      percent: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    }));

  return {
    total,
    dustyCount,
    oldest,
    topDomains,
    bookmarks,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Picks `count` dusty bookmarks for the rescue CTA, preferring older items with
 * variety across domains.
 */
export function pickDusty(
  items: ParsedBookmark[],
  count = 5,
  options: PickDustyOptions = {},
): ParsedBookmark[] {
  if (count <= 0 || items.length === 0) return [];
  const nowMs = options.nowMs ?? Date.now();
  const dustyCutoff = nowMs - ONE_YEAR_MS;
  const exclude = new Set<string>(options.excludeUrls ?? []);

  const available = items.filter((b) => !exclude.has(b.normalizedUrl) && !exclude.has(b.url));
  if (available.length === 0) return [];

  const dusty = available.filter((b) => b.addedAt === null || b.addedAt <= dustyCutoff);
  const pool = dusty.length >= count ? dusty : available;

  const rng = options.seed !== undefined ? mulberry32(options.seed) : Math.random;

  // Score each item: older items get a boost, plus jitter so re-rolls feel fresh.
  const scored = pool.map((item) => {
    const ageYears = item.addedAt !== null ? Math.max(0, (nowMs - item.addedAt) / ONE_YEAR_MS) : 2;
    const score = Math.min(ageYears, 10) * 0.4 + rng() * 3.0;
    return { item, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const picked: ParsedBookmark[] = [];
  const usedDomains = new Set<string>();
  const overflow: ParsedBookmark[] = [];

  for (const { item } of scored) {
    if (picked.length >= count) break;
    if (!usedDomains.has(item.domain)) {
      picked.push(item);
      usedDomains.add(item.domain);
    } else {
      overflow.push(item);
    }
  }

  for (const item of overflow) {
    if (picked.length >= count) break;
    picked.push(item);
  }

  return picked;
}
