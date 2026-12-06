import type { Collection, WithId } from "mongodb";
import { LIANKI_USERSCRIPT_VERSION } from "@/lib/userscript-version";
import DIE from "phpdie";
import { sflow, TextEncoderStream } from "sflow";
import {
  type Card,
  createEmptyCard,
  fsrs,
  generatorParameters,
  type Grade,
  Rating,
  RecordLogItem,
  type ReviewLog,
} from "ts-fsrs";
import { z } from "zod";
import { revalidateTag } from "next/cache";
import { dueMs } from "./ems";
import {
  buildNextDueQuery,
  compareHLC,
  excludeDomainsRegExp,
  type HLC,
  newServerHLC,
  sameOriginQuery,
  RATING_MAP,
} from "./fsrs-helpers";
import { getFSRSNotesCollection } from "./getFSRSNotesCollection";
import { getWatchStatsStore } from "./getWatchStatsStore";
import {
  asReviewOrder,
  DEFAULT_REVIEW_ORDER,
  reviewOrderMongo,
  lookupYoutubeLanguages,
  sanitizeWatchStats,
  summarizeWatch,
  youtubeVideoId,
  type ReviewOrder,
} from "@lianki/core";
import { authUserOrNull } from "./signInEmail";
import { PreferencesD1Repo } from "@/lib/repos/d1Repos";
import { db as mongoDb } from "./db";
import { getHeatmapCacheTag } from "./lib/heatmap-cache";
import { normalizeUrl } from "@/lib/normalizeUrl";
import { probeReachability } from "@/lib/probe";
import { previewPolicy } from "@/lib/review-preview";
import { cfg } from "@/lib/config-store";
import { originOf } from "@/lib/next-card";
import { checkRateLimit } from "@/lib/rateLimit";
import { escapeHtml, safeHref, scriptJson } from "@/lib/security/escape";
import { offSiteWritingGet } from "@/lib/security/route-guard";
import { restoreNoteFromExport } from "@/lib/yaml-export";
import {
  bulkDeleteNotes,
  hostGroups,
  bulkUpsertNotes,
  parseQueryOptions,
  queryNotes,
  storeStats,
} from "./lib/notesAdmin";
import { dbBackend, getD1 } from "@/lib/d1";
import { focusTermRegexes, parseFocus } from "@lianki/core/reviewFocus";
import { D1FsrsCollection } from "./fsrsNotesD1Collection";
import { cleanTitle, dropCountSeenChanging } from "@lianki/core/titleClean";
import { titleRulesForUser } from "@/lib/titles/server";

/**
 * The FSRS notes collection for the active backend. In D1 mode this is a shim
 * exposing the MongoDB Collection methods the handler uses; the handler body
 * is backend-agnostic.
 */
/** FSRS notes collection for the active DB backend (D1 shim or MongoDB). */
export function getFsrsNotes(email?: string): Collection<FSRSNote> {
  if (dbBackend() === "d1") {
    return new D1FsrsCollection(getD1(), email ?? "") as unknown as Collection<FSRSNote>;
  }
  return getFSRSNotesCollection(email);
}

export type { HLC } from "./fsrs-helpers";

// FSRSNote moved to lib/core/fsrsNote.ts (Next-free) for reuse by the D1 repos
// and the CF-native worker; imported for local use + re-exported so existing
// imports keep working.
import type { FSRSNote } from "@/lib/core/fsrsNote";
export type { FSRSNote };

// Configure FSRS with fuzz enabled to prevent review bunching
// Fuzz adds small random variations (±2.5% by default) to scheduled intervals
// This prevents cards added on the same day from all being due at the exact same time
const fsrsConfig = fsrs(
  generatorParameters({
    enable_fuzz: true, // Explicitly enable fuzz (default is true, but making it explicit)
  }),
);

/**
 * The signed-in user's next-card order. Preferences are keyed by user id while
 * the FSRS handler works in emails, so this resolves the user separately.
 * Any failure yields the historical order — a preference lookup must never be
 * able to block reviewing.
 */
async function getReviewOrder(): Promise<ReviewOrder> {
  try {
    const user = await authUserOrNull();
    if (!user?.id) return DEFAULT_REVIEW_ORDER;
    if (dbBackend() === "d1") return await new PreferencesD1Repo(getD1(), user.id).reviewOrder();
    const prefs = await mongoDb.collection("preferences").findOne({ userId: user.id });
    return asReviewOrder(prefs?.reviewOrder);
  } catch {
    return DEFAULT_REVIEW_ORDER;
  }
}

function nextDueQuery(req: Request, excludeUrl?: string) {
  const url = new URL(req.url, "http://localhost");
  const excludeDomains = url.searchParams.get("excludeDomains")?.split(",").filter(Boolean) ?? [];
  // Allow excludeUrl from query param as fallback (used by next-url endpoint)
  const exclude = excludeUrl ?? url.searchParams.get("excludeUrl") ?? undefined;
  // Review focus arrives per request because it is per device: the userscript
  // and the site each keep their own, and neither syncs. Without passing it
  // through, a cloud-picked next card would ignore a filter the local deck
  // honours, and the two would disagree card by card.
  const include = url.searchParams.get("include")?.trim();
  const focus = include ? parseFocus(JSON.stringify({ query: include, until: null })) : null;
  return buildNextDueQuery(excludeDomains, exclude, focus ? focusTermRegexes(focus) : undefined);
}

/**
 * Caps on `POST /api/fsrs/batch-add`.
 *
 * The importer accepts pasted markdown, so "how many urls" is whatever the user
 * had in their clipboard. The cap makes an oversized paste a clear 400 instead
 * of an opaque failure, and the concurrency bound keeps one request from firing
 * hundreds of simultaneous D1 writes.
 */
const BATCH_ADD_MAX = 500;
const BATCH_ADD_CONCURRENCY = 10;

/**
 * Whether this is a url we will store.
 *
 * `normalizeUrl` does NOT reject prose — it hands back "not a url at all"
 * unchanged — so without this check pasted text becomes cards. The importer
 * filters client-side too, but the endpoint cannot trust that.
 */
function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The GETs here that write: grading, deleting, and the legacy /repeat page,
 * which adds the card its `url` names. Kept as GETs for installed userscripts
 * and the CLI, but never from another site or host (fsrsHandler).
 */
export function isMutatingGet(pathname: string): boolean {
  return /^\/api\/fsrs\/(review\/|delete(\/|$)|repeat(\/|$))/i.test(pathname);
}

/**
 * A card's url as the legacy pages open it: anything but a script url
 * (`javascript:`, `data:`, `vbscript:`), which would run on lianki.com. Asked of
 * the URL parser, as the browser will: it drops tabs and newlines inside the
 * scheme, which a pattern over the raw text would miss. What doesn't parse
 * has no scheme, so it stays a relative link.
 */
export function openable(url: string): string {
  try {
    const { protocol } = new URL(url);
    if (protocol === "javascript:" || protocol === "data:" || protocol === "vbscript:")
      return "about:blank";
  } catch {}
  return url;
}

export const fsrsHandler = async (req: Request, email?: string) => {
  const FSRSNotes = getFsrsNotes(email);

  // Next-card order preference. Resolved once per request and reused, so every
  // "what comes next" decision in this handler agrees. Failure falls back to the
  // historical order rather than breaking review.
  let _order: 1 | -1 | null = null;
  const dueSort = async (): Promise<{ "card.due": 1 | -1 }> => {
    if (_order === null) _order = reviewOrderMongo(await getReviewOrder());
    return { "card.due": _order };
  };

  // Title rules, resolved once per request: a batch add saves hundreds of notes.
  let _titleRules: ReturnType<typeof titleRulesForUser> | null = null;
  const titleRules = () => (_titleRules ??= titleRulesForUser());

  /**
   * The title to store for a page being saved (docs/title-clean.md): every way
   * of saving goes through here, so an old userscript or a bookmarklet is
   * cleaned too. Saved again with a number that moved, on a site no rule knows,
   * the stored title shows it was a counter. Titles are not what cards are
   * matched by (the url is), so this cannot make or merge a card.
   */
  async function capturedTitle(title: string, url: string) {
    const clean = cleanTitle(title, { url, rules: await titleRules() });
    if (!clean.startsWith("(") && !clean.startsWith("（")) return clean;
    const stored = await FSRSNotes.findOne({ url });
    return dropCountSeenChanging(clean, stored?.title);
  }

  /** A stored title as the legacy pages show it. Never written back. */
  const shownTitle = async (note: { title?: string; url: string }) =>
    note.title ? cleanTitle(note.title, { url: note.url, rules: await titleRules() }) : note.title;

  /**
   * The next card to review, preferring the origin the user is already on.
   *
   * `current` is the page they are reviewing from: the card just graded, or
   * for /next-url the `excludeUrl` the userscript sends. Cards on the same
   * origin — scheme, host and port, exactly as the browser defines it — are
   * served first: a same-origin hop is a cheap navigation and no context switch
   * for the reader, and FSRS is indifferent to the order due cards are cleared
   * in. It is a preference, not a filter: with that origin drained the plain
   * due pick takes over, so nobody gets trapped on one site.
   *
   * Within each step the user's own reviewOrder decides which end of the due
   * pile to take — the two preferences compose: same origin first, then their
   * chosen order inside it.
   */
  async function findNextDue(req: Request, current?: string) {
    const base = nextDueQuery(req, current);
    const sort = await dueSort();
    const origin = originOf(
      current ?? new URL(req.url, "http://localhost").searchParams.get("excludeUrl"),
    );
    if (origin) {
      const same = await FSRSNotes.findOne(sameOriginQuery(base, origin), { sort });
      if (same) return same;
    }
    return FSRSNotes.findOne(base, { sort });
  }

  type RegexRoutes = Record<
    string,
    (req: Request, options: { params: Record<string, string> }) => Promise<Response>
  >;

  const routes: RegexRoutes = {
    // due cards
    "GET /$": async () =>
      HTMLR(
        sflow([
          sflow(`
<a href='/next'>next</a>
<a href='/all'>all</a>
`),
          notesPreviewFlow(),
        ]).confluenceByConcat(),
      ),
    "GET /all$": async () =>
      new Response(
        sflow(FSRSNotes.find({ "card.due": { $lte: new Date() } }, { sort: { "card.due": 1 } }))
          .map((note) => `window.open(${scriptJson(openable(note.url))})`)
          .onFlush((c) =>
            c.enqueue("window.close(); alert('ALL REVIEWS DONE, IT s TIME TO LEARN NEW TRICKS')"),
          )
          .join("\n"),
        { headers: { "content-type": "text/html" } },
      ),
    "GET /add(?:/|$|\\?)": async (req, options) => JSONR(saveQueryNote(req, options)),
    "POST /api/fsrs/add/?$": async (req) => JSONR(saveQueryNoteByJSONData(req)),
    "POST /api/fsrs/batch-add/?$": async (req) => {
      // Two shapes, because two callers predate each other: `urls` (LearnClient
      // and the blog import) and `items` (the paste-links importer, which
      // carries the title out of a markdown link so the card is not named after
      // its own url).
      const zBatchAddNote = z.object({
        urls: z.array(z.string()).optional(),
        items: z.array(z.object({ url: z.string(), title: z.string().nullish() })).optional(),
      });
      const input = await req.json();
      const { urls, items } = zBatchAddNote.parse(input);

      const all = [...(items ?? []), ...(urls ?? []).map((url) => ({ url, title: undefined }))];

      // Checked here rather than as a zod refinement: a thrown ZodError leaves
      // this route as a 500 with a text body ("Error: [" and the issue array),
      // and the importer surfaces `error` to the user. "Too many urls" is the
      // caller's mistake and has to say so.
      if (all.length === 0) {
        return JSONR({ success: false, error: "no urls given" }, 400);
      }
      if (all.length > BATCH_ADD_MAX) {
        return JSONR({ success: false, error: `at most ${BATCH_ADD_MAX} urls per request` }, 400);
      }

      let created = 0;
      let existed = 0;
      let failed = 0;
      const rejected: string[] = [];

      // Bounded concurrency, not Promise.allSettled over everything: the
      // importer accepts a pasted markdown file, and 500 simultaneous upserts
      // both exceed the Workers subrequest limit and contend on the same rows.
      for (let i = 0; i < all.length; i += BATCH_ADD_CONCURRENCY) {
        const chunk = all.slice(i, i + BATCH_ADD_CONCURRENCY);
        const results = await Promise.allSettled(
          chunk.map(async (item) => {
            // Anything unparseable is reported back rather than counted as a
            // failure: pasted prose is full of bare words that look like links.
            if (!isHttpUrl(item.url)) return { kind: "rejected" as const, url: item.url };
            let normalized: string;
            try {
              normalized = normalizeUrl(item.url);
            } catch {
              return { kind: "rejected" as const, url: item.url };
            }
            const before = await FSRSNotes.findOne({ url: normalized });
            await saveNote({ url: normalized, title: item.title ?? undefined });
            return { kind: before ? ("existed" as const) : ("created" as const) };
          }),
        );
        for (const r of results) {
          if (r.status === "rejected") failed++;
          else if (r.value.kind === "rejected") rejected.push(r.value.url);
          else if (r.value.kind === "existed") existed++;
          else created++;
        }
      }

      return JSONR({
        success: true,
        // `count` is what the older callers read; it means "saved", which is
        // created plus already-present, and excludes rejects.
        count: created + existed,
        created,
        existed,
        failed,
        rejected,
        total: all.length,
      });
    },
    "GET /api/fsrs/due(?:/|$|\\?)": async (req) => {
      const url = new URL(req.url, "http://localhost");
      const limit = parseInt(url.searchParams.get("limit") ?? "10", 10);
      const excludeDomains =
        url.searchParams.get("excludeDomains")?.split(",").filter(Boolean) ?? [];

      const query: any = { "card.due": { $lte: new Date() } };
      if (excludeDomains.length > 0) {
        query.url = {
          $not: excludeDomainsRegExp(excludeDomains),
        };
      }

      const cards = await FSRSNotes.find(query, { sort: await dueSort(), limit }).toArray();

      return JSONR({
        cards: cards.map((note) => ({
          _id: note._id.toString(),
          url: note.url,
          title: note.title,
          card: note.card,
          log: note.log,
          notes: note.notes,
          hlc: note.hlc || newServerHLC(),
        })),
      });
    },
    "GET /api/fsrs/options(?:/|$|\\?)": async (req, options) => {
      const note = (await getQueryNote(req, options)) ?? DIE("note not found");
      const repeatRecord = fsrsConfig.repeat(note.card, new Date());
      return JSONR({
        id: (note as WithId<FSRSNote> & { _id: string })._id.toString(),
        options: ([Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as const).map(
          (rating, i) => ({
            rating,
            label: ["Again", "Hard", "Good", "Easy"][i],
            due: dueMs(repeatRecord[rating].card.due),
          }),
        ),
      });
    },
    // Existence probe for the offline sync queue. The userscript has always
    // called this; it was never implemented on any backend, so that queue step
    // silently 404'd for every user.
    "GET /api/fsrs/get(?:/|$|\\?)": async (req, opts) => {
      const { url } = getParams(req, opts);
      const note = await FSRSNotes.findOne({ url: normalizeUrl(url) });
      if (!note) return JSONR({ error: "note not found" }, 404);
      return JSONR({ _id: note._id.toString(), url: note.url, title: note.title ?? null });
    },
    "GET /api/fsrs/next-url(?:/|$|\\?)": async (req) => {
      const note = await findNextDue(req);
      return JSONR({ url: note?.url ?? null, title: note?.title ?? null });
    },
    // Only the authenticated queue's next card can be checked: no arbitrary target URL.
    "GET /api/fsrs/next-preview(?:/|$|\\?)": async (req) => {
      if (!email) return JSONR({ error: "login-required" }, 401);
      const identity = requireEmail();
      const note = await findNextDue(req);
      const result = {
        url: note?.url ?? null,
        title: note?.title ?? null,
        previewUrl: null as string | null,
      };
      if (note && (await cfg("review.nextPreview"))) {
        const max = await cfg("review.previewChecksPerMinute");
        if (checkRateLimit(`review-preview:${identity}`, { windowMs: 60000, max }).allowed) {
          const policy = await previewPolicy(note.url, new URL(req.url).origin, {
            timeoutMs: await cfg("review.previewHeadTimeoutMs"),
          });
          if (policy.allowed && policy.url) result.previewUrl = policy.url;
        }
      }
      const response = await JSONR(result);
      response.headers.set("cache-control", "private, no-store");
      return response;
    },
    "GET /api/fsrs/review/(?<rating>1|2|3|4|again|hard|good|easy)(?:/|$|\\?)": async (
      req,
      options,
    ) => {
      const params = getParams(req, options);
      const rating = RATING_MAP[params.rating] ?? DIE("unknown rating: " + String(params.rating));
      const note = (await getQueryNote(req, options)) ?? DIE("note not found");
      const reviewedCard = await reviewed(note, rating);

      const nextNote = await findNextDue(req, note.url);

      return JSONR({
        ok: true,
        due: dueMs(reviewedCard.card.due),
        nextUrl: nextNote?.url ?? null,
        nextTitle: nextNote?.title ?? null,
      });
    },
    "POST /api/fsrs/review/(?<rating>1|2|3|4|again|hard|good|easy)(?:/|$|\\?)": async (
      req,
      options,
    ) => {
      const params = getParams(req, options);
      const rating = RATING_MAP[params.rating] ?? DIE("unknown rating: " + String(params.rating));

      const note = (await getQueryNote(req, options)) ?? DIE("note not found");

      // Parse client HLC if provided
      const zReviewBody = z.object({
        hlc: z
          .object({
            timestamp: z.number(),
            counter: z.number(),
            deviceId: z.string(),
          })
          .optional(),
      });

      let clientHLC: HLC | undefined;
      try {
        const body = await req.json();
        const parsed = zReviewBody.parse(body);
        clientHLC = parsed.hlc;
      } catch {
        // Body is optional, continue without HLC
      }

      // Check for conflicts
      if (clientHLC && note.hlc) {
        const comparison = compareHLC(clientHLC, note.hlc);
        if (comparison < 0) {
          // Client HLC is older than server - reject update
          return JSONR(
            {
              ok: false,
              error: "conflict",
              message: "Server has newer version",
              serverHLC: note.hlc,
              card: note.card,
              log: note.log,
            },
            409,
          );
        }
      }

      const reviewedCard = await reviewed(note, rating, clientHLC);

      const nextNote = await findNextDue(req, note.url);

      return JSONR({
        ok: true,
        due: dueMs(reviewedCard.card.due),
        card: reviewedCard.card,
        log: reviewedCard.log,
        hlc: reviewedCard.hlc,
        nextUrl: nextNote?.url ?? null,
        nextTitle: nextNote?.title ?? null,
      });
    },
    "GET /api/fsrs/delete(?:/|$|\\?)": async (req, opt) => deleteByQuery(req, opt),
    // The same as POST: the GET stays for installed userscripts and the CLI.
    "POST /api/fsrs/delete(?:/|$|\\?)": async (req, opt) => deleteByQuery(req, opt),
    // ── Data management (/data) ──────────────────────────────────────────
    // Filtered, paged listing behind the data table.
    "GET /api/fsrs/list(?:/|$|\\?)": async (req) => {
      const email = requireEmail();
      const params = new URL(req.url, "http://localhost").searchParams;
      return JSONR(await queryNotes(email, parseQueryOptions(params)));
    },
    // Is a card's page still answering? Asked by the userscript before it sends
    // you to the next card — see lib/probe.ts for why the server does this and
    // not the browser.
    "GET /api/fsrs/probe(?:/|$|\\?)": async (req) => {
      requireEmail();
      const url = new URL(req.url, "http://localhost").searchParams.get("url") ?? "";
      if (!url) return JSONR({ error: "url is required" }, 400);
      return JSONR(await probeReachability(url));
    },
    // Every host in the deck with its counts — the by-host cleanup panel.
    "GET /api/fsrs/hosts(?:/|$|\\?)": async () =>
      JSONR({ hosts: await hostGroups(requireEmail()) }),
    // Cloud-store counts for the three-store console.
    "GET /api/fsrs/stats(?:/|$|\\?)": async () => JSONR(await storeStats(requireEmail())),
    "POST /api/fsrs/bulk-delete/?$": async (req) => {
      const email = requireEmail();
      const input = z
        .object({
          urls: z.array(z.string()).max(1000).optional(),
          all: z.boolean().optional(),
          confirm: z.string().optional(),
        })
        .parse(await req.json());

      // The typed confirmation is re-checked here, not just in the dialog: a
      // wipe-everything endpoint must not be reachable by a bare POST.
      if (input.all && input.confirm !== "DELETE") {
        return JSONR({ error: 'confirm: "DELETE" required to delete all notes' }, 400);
      }
      if (!input.all && !input.urls?.length) {
        return JSONR({ error: "urls or all is required" }, 400);
      }
      if (!allowMutation(`fsrs-bulk-delete:${email}`)) return tooManyRequests();

      const result = await bulkDeleteNotes(email, {
        urls: input.urls?.map((u) => normalizeUrl(u)),
        all: input.all,
      });
      invalidateHeatmap(email);
      return JSONR({ ok: true, ...result });
    },
    // Local (IndexedDB) → Cloud push. HLC-merged inside bulkUpsertNotes.
    "POST /api/fsrs/bulk-upsert/?$": async (req) => {
      const email = requireEmail();
      const { notes } = z
        .object({ notes: z.array(z.record(z.string(), z.unknown())).max(500) })
        .parse(await req.json());
      if (!allowMutation(`fsrs-bulk-upsert:${email}`)) return tooManyRequests();

      const parsed = notes
        .map((raw) => restoreNoteFromExport(raw) as unknown as FSRSNote)
        .filter((n) => typeof n.url === "string" && n.url)
        .map((n) => ({ ...n, url: normalizeUrl(n.url) }));

      const result = await bulkUpsertNotes(email, parsed);
      invalidateHeatmap(email);
      return JSONR({ ok: true, ...result, received: notes.length });
    },
    "PATCH /api/fsrs/notes(?:/|$|\\?)": async (req, opt) => {
      const note = (await getQueryNote(req, opt)) ?? DIE("note not found");
      // `notes` is the userscript's annotation field; `title` was previously
      // only settable at save time, which left the data table with nothing to
      // rename a card through. Both are optional so the userscript's existing
      // `{ notes }` payload is unaffected.
      const patch = z
        .object({ notes: z.string().max(128).optional(), title: z.string().max(512).optional() })
        .parse(await req.json());
      const $set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      if (!Object.keys($set).length) return JSONR({ error: "nothing to update" }, 400);
      await FSRSNotes.updateOne({ url: note.url }, { $set });
      return JSONR({ ok: true });
    },
    "PATCH /api/fsrs/update-url(?:/|$|\\?)": async (req) => {
      const { oldUrl, newUrl } = z
        .object({ oldUrl: z.string(), newUrl: z.string() })
        .parse(await req.json());
      const result = await FSRSNotes.updateOne(
        { url: normalizeUrl(oldUrl) },
        { $set: { url: normalizeUrl(newUrl) } },
      );
      return JSONR({ ok: result.matchedCount > 0 });
    },
    "POST /api/fsrs/speed-markers(?:/|$|\\?)": async (req) => {
      const { url, markers } = z
        .object({
          url: z.string(),
          markers: z.record(z.number(), z.number()),
        })
        .parse(await req.json());
      const normalized = normalizeUrl(url);
      await FSRSNotes.updateOne(
        { url: normalized },
        { $set: { speedMarkers: markers } },
        { upsert: true },
      );
      return JSONR({ ok: true });
    },
    "GET /api/fsrs/speed-markers(?:/|$|\\?)": async (req, opts) => {
      const { url } = getParams(req, opts);
      const normalized = normalizeUrl(url);
      const note = await FSRSNotes.findOne({ url: normalized });
      return JSONR({ markers: note?.speedMarkers ?? {} });
    },
    // Per-video watch time. Stored apart from the note (see getWatchStatsStore)
    // so merely playing a video never enqueues a review card.
    // `watch/?` then the end or a query: the sub-routes below (overview, enrich)
    // must not be swallowed by these, since the table is matched last-first.
    "POST /api/fsrs/watch/?(?:$|\\?)": async (req) => {
      const body = await req.json().catch(() => null);
      const { url, title, stats } = z
        .object({
          url: z.string(),
          title: z.string().max(512).optional().nullable(),
          stats: z.unknown().optional(),
        })
        .parse(body);
      const row = await getWatchStatsStore(email).merge(
        normalizeUrl(url),
        sanitizeWatchStats(stats),
        title ?? undefined,
      );
      return JSONR({ ok: true, stats: row.stats, summary: summarizeWatch(row.stats) });
    },
    "GET /api/fsrs/watch/overview(?:/|$|\\?)": async (req, opts) => {
      const { top } = getParams(req, opts);
      const limit = Math.min(100, parseInt(top ?? "20", 10) || 20);
      return JSONR(await getWatchStatsStore(email).overview(limit));
    },
    // Fill in missing audio languages from the YouTube Data API (/stats, "Identify
    // languages"). The client cannot read a video's audio language
    // (ytInitialPlayerResponse is out of reach of a userscript sandbox and of an
    // MV3 isolated world), so rows arrive unlabelled. Explicit, never on sync: it
    // spends API quota. Without a key: 501 `youtube-not-configured`.
    "POST /api/fsrs/watch/enrich(?:/|$|\\?)": async () => {
      const apiKey = process.env.YOUTUBE_API_KEY;
      if (!apiKey) return JSONR({ error: "youtube-not-configured" }, 501);
      if (!checkRateLimit(`watch-enrich:${email}`, { windowMs: 60_000, max: 3 }).allowed)
        return JSONR({ error: "rate-limited" }, 429);
      const store = getWatchStatsStore(email);
      const pending = (await store.listTop(500))
        .filter((r) => !r.lang)
        .map((row) => ({ row, id: youtubeVideoId(row.url) }))
        .filter((x): x is { row: (typeof x)["row"]; id: string } => !!x.id)
        .slice(0, 200); // bound the quota spend per request
      if (!pending.length) return JSONR({ ok: true, checked: 0, labelled: 0 });
      const found = await lookupYoutubeLanguages(
        pending.map((p) => p.id),
        apiKey,
      );
      let labelled = 0;
      for (const { row, id } of pending) {
        const hit = found.get(id);
        if (!hit?.lang) continue;
        // Through the CRDT under its own device id, so the label merges like any
        // other observation instead of overwriting a device's own.
        const last = new Date().toISOString();
        await store.merge(
          row.url,
          {
            v: 1,
            by: { server: { wall: 0, media: 0, sessions: 0, days: {}, lang: hit.lang, last } },
          },
          row.title ?? hit.title,
        );
        labelled++;
      }
      return JSONR({ ok: true, checked: pending.length, labelled });
    },
    "GET /api/fsrs/watch/?(?:$|\\?)": async (req, opts) => {
      const { url } = getParams(req, opts);
      const row = await getWatchStatsStore(email).getByUrl(normalizeUrl(url));
      return JSONR({
        stats: row?.stats ?? { v: 1, by: {} },
        summary: summarizeWatch(row?.stats),
      });
    },
    "GET /api/fsrs/next(?:/|\\?|$)": async () =>
      new Response(
        sflow(FSRSNotes.find({ "card.due": { $lte: new Date() } }, { sort: await dueSort() }))
          .limit(1)
          .map((note) => {
            const url = scriptJson(openable(note.url));
            const q = new URLSearchParams({
              id: note._id.toString(),
            }).toString();
            return `window.open(${url}); location.href='/api/fsrs/repeat/?${q}'`;
          })
          .onFlush((c) =>
            c.enqueue("window.close(); alert('ALL REVIEWS DONE, IT s TIME TO LEARN NEW TRICKS')"),
          )
          .map((script) => `<script>${script}</script>`)
          .join("\n")
          .by(new TextEncoderStream()),
        { headers: { "content-type": "text/html" } },
      ),
    // preview repeats
    "GET /api/fsrs/repeat(?:/|$|\\?)": async (req, opt) => {
      const note = (await saveQueryNote(req, opt)) ?? DIE("note not found");
      const search = new URLSearchParams({
        id: note._id.toString(),
      }).toString();
      const shown = await shownTitle(note as FSRSNote);
      const doctitle = `[${dueMs(note.card.due)}] ${shown ?? note.url}`;
      return HTMLR(
        sflow([
          sflow(`Current due: ${dueMs(note.card.due)}`),

          sflow(`<script>document.title = ${scriptJson(doctitle)};</script>`),

          sflow(`<br/>`),
          sflow(Object.values(fsrsConfig.repeat(note.card, new Date())))
            .map(
              (logitem, i) =>
                `<a href="javascript:review(${i + 1})" rel="noopener noreferrer" accessKey='${
                  i + 1
                }'>${["Again", "Hard", "Good", "Easy"][i]} ${dueMs(
                  (logitem as RecordLogItem).card.due,
                )}</a>`,
            )
            .join("<br/>"),
          sflow(`<br/>`),

          sflow(`
            <div>
              hotkeys: <br/>
              hjlm = easy, good, again, delete <br/>
              asdt = easy, good, again, delete <br/>
              1,2,3,4,5 = again, hard, good, easy, delete <br/>
            </div>
            <script>
            async function review(rating) {
              await fetch('/api/fsrs/review/' + rating + '/?${search}');
              location.href = '/api/fsrs/next';
            }
            async function deleteCard() {
              await fetch('/api/fsrs/delete/?${search}');
              location.href = '/api/fsrs/next';
            }
            addEventListener('keydown', (e) => {
              if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
              // no modifier keys
              if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
              if (e.code === 'Digit1') review(1);
              if (e.code === 'Digit2') review(2);
              if (e.code === 'Digit3') review(3);
              if (e.code === 'Digit4') review(4);
              if (e.code === 'Digit5') deleteCard();

              // wasd: a again, s hard, w good, d easy; t delete
              if (e.code === 'KeyA') review(1);
              if (e.code === 'KeyS') review(2);
              if (e.code === 'KeyW') review(3);
              if (e.code === 'KeyD') review(4);
              if (e.code === 'KeyT') deleteCard();

              // hjkl: h again, j hard, k good, l easy; m delete
              if (e.code === 'KeyH') review(1);
              if (e.code === 'KeyJ') review(2);
              if (e.code === 'KeyK') review(3);
              if (e.code === 'KeyL') review(4);
              if (e.code === 'KeyM') deleteCard();
            });
          </script>`),

          sflow(`<br/>`),
          sflow(
            `Reviewing <a target="_blank" href="${safeHref(note.url)}">${escapeHtml(
              (shown?.replace(/$/, " - ") ?? "") + note.url,
            )}</a>`,
          ),
          sflow("<br/>"),
          sflow(`<a href="javascript:deleteCard()" accessKey='5'> DELETE </a>`),

          sflow("<br/>"),
          sflow("Due cards:"),
          sflow(FSRSNotes.countDocuments({ "card.due": { $lte: new Date() } })).map(String),
          sflow("<br/>"),
          sflow("Total cards:"),
          sflow(FSRSNotes.countDocuments({})).map(String),
          sflow("<br/>"),
          sflow("<br/>"),
        ]).confluenceByConcat(),
      );
    },
    // click btns
    "GET /review/(?<rating>1|2|3|4|again|hard|good|easy)(?:/|$|\\?)": async (req, options) => {
      const params = getParams(req, options);
      const rating = RATING_MAP[params.rating] ?? DIE("unknown rating: " + String(params.rating));

      const note = (await getQueryNote(req, options)) ?? DIE("note not found");
      const reviewdCard = await reviewed(note, rating);
      const due = dueMs(reviewdCard.card.due);
      return HTMLR(
        sflow(
          [
            `Reviewed, Next review after ${due}<br/><br/>\n`,
            `<a href="/next" autofocus>Next Card</a><br/>\n`,
            `<script>window.open('/next', 'fsrs-reviewing');</script>\n`,
          ],
          notesPreviewFlow(),
        ),
      );
    },
    "GET /review-and-close/(?<rating>1|2|3|4|again|hard|good|easy)(?:/|$|\\?)": async (
      req,
      options,
    ) => {
      const params = getParams(req, options);
      const rating = RATING_MAP[params.rating] ?? DIE("unknown rating: " + String(params.rating));

      const note = (await getQueryNote(req, options)) ?? DIE("note not found");
      const reviewdCard = await reviewed(note, rating);
      const due = dueMs(reviewdCard.card.due);
      return HTMLR(
        sflow(
          [
            `Reviewed, Next review after ${due}<br/><br/>\n`,
            `<a href="/next" autofocus accessKey='1'>Next Card</a><br/>\n`,
            `<script>window.close();</script>\n`,
          ],
          notesPreviewFlow(),
        ),
      );
    },
    "GET /delete-confirm(?:/|$|\\?)": async (req, opt) => {
      const note = (await getQueryNote(req, opt)) ?? DIE("fail to find note");
      return HTMLR(
        `Are you sure you want to delete <a href="${safeHref(note.url)}">${escapeHtml(
          note.url,
        )}</a>?<br/><a href="/delete/?${new URLSearchParams({
          // url: note.url,
          id: note._id.toString(),
        }).toString()}">YES</a> <a href="/list">NO</a>`,
      );
    },
    "GET /delete(?:/|$|\\?)": async (req, opt) => {
      const note = (await getQueryNote(req, opt)) ?? DIE("fail to find note");
      await FSRSNotes.deleteOne({ url: note.url });
      return HTMLR(
        // `<script>window.open('/next', 'fsrs-reviewing');</script>\n`
        `<script>window.close();</script>\n`, // list mode
      );
    },
    "GET /delete-and-close(?:/|$|\\?)": async (req, opt) => {
      const note = (await getQueryNote(req, opt)) ?? DIE("fail to find note");
      await FSRSNotes.deleteOne({ url: note.url });
      return HTMLR(`<script>window.close();</script>\n`);
    },
  };

  async function deleteByQuery(req: Request, opt: { params?: Record<string, string> }) {
    const note = (await getQueryNote(req, opt)) ?? DIE("note not found");
    await FSRSNotes.deleteOne({ url: note.url });

    const nextNote = await findNextDue(req, note.url);

    return JSONR({
      ok: true,
      nextUrl: nextNote?.url ?? null,
      nextTitle: nextNote?.title ?? null,
    });
  }

  function notesPreviewFlow(): sflow<string> {
    return sflow(
      sflow(`<pre>\n`),

      sflow("Total cards:"),
      sflow(FSRSNotes.countDocuments({})).map(String),
      sflow("\n"),

      sflow("Due cards:"),
      sflow(FSRSNotes.countDocuments({ "card.due": { $lte: new Date() } })).map(String),
      sflow("\n"),

      sflow(FSRSNotes.find({}, { sort: { "card.due": 1 } }))
        .map(
          async (note) =>
            `${dueMs(note.card.due)} ${escapeHtml(((await shownTitle(note))?.replace(/$/, " - ") ?? "") + note.url)}`,
        )
        .join("\n"),
      sflow("\n"),

      sflow(`</pre>\n`),
    );
  }

  function HTMLR(html: BodyInit): Response | PromiseLike<Response> {
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  async function reviewed(note: FSRSNote, grade: Grade, clientHLC?: HLC) {
    const { card, log } = fsrsConfig.repeat(note.card, new Date())[grade];
    const url = note.url;

    // Generate new server HLC
    const newHLC = clientHLC
      ? {
          // Use client HLC if newer
          timestamp: Math.max(clientHLC.timestamp, Date.now()),
          counter: clientHLC.timestamp >= Date.now() ? clientHLC.counter + 1 : 0,
          deviceId: clientHLC.deviceId,
        }
      : newServerHLC(note.hlc);

    let result;
    try {
      result = await FSRSNotes.findOneAndUpdate(
        { url },
        { $set: { card, hlc: newHLC }, $push: { log } },
        { returnDocument: "after", upsert: true },
      );
    } catch (err) {
      DIE(
        new Error(`Database update failed for review: ${url}`, {
          cause: err,
        }),
      );
    }

    if (!result) {
      DIE(`Failed to update note after review. URL: ${url}`);
    }

    // Invalidate heatmap cache after review
    if (email) {
      try {
        revalidateTag(getHeatmapCacheTag(email), "default");
      } catch (err) {
        // Log but don't fail the review on cache invalidation errors
        console.warn(`Failed to invalidate heatmap cache for ${email}:`, err);
      }
    }

    return result;
  }

  /** Routes that write per-user data cannot run without an identified user. */
  function requireEmail(): string {
    return email || DIE("Login required");
  }

  function allowMutation(key: string): boolean {
    return checkRateLimit(key, { windowMs: 60_000, max: 20 }).allowed;
  }

  async function tooManyRequests() {
    return JSONR({ error: "Too many requests, try again shortly" }, 429);
  }

  /** Best-effort: a stale heatmap must never fail the mutation that caused it. */
  function invalidateHeatmap(forEmail: string) {
    try {
      revalidateTag(getHeatmapCacheTag(forEmail), "default");
    } catch (err) {
      console.warn(`Failed to invalidate heatmap cache for ${forEmail}:`, err);
    }
  }

  async function JSONR<T>(data: T | Promise<T>, status: number = 200) {
    return new Response(JSON.stringify(await data), {
      status,
      headers: {
        "content-type": "application/json",
        "x-lianki-version": LIANKI_USERSCRIPT_VERSION,
      },
    });
  }
  async function saveQueryNoteByJSONData(req: Request) {
    const zAddNote = z.object({
      url: z.string(),
      title: z.string().optional().nullable(),
      // An explicit "restore" from the review dialog: the user is looking at a
      // card they deleted and asking for it back. A plain add must never do
      // this, which is why it is a separate, opt-in field.
      restore: z.boolean().optional(),
    });
    const input = await req.json();
    const { url, title, restore } = zAddNote.parse(input);
    const resp = await saveNote({ url, title: title ?? undefined, restore });

    // Include review options in response to save an API call
    const repeatRecord = fsrsConfig.repeat(resp.card, new Date());
    const options = ([Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as const).map(
      (rating, i) => ({
        rating,
        label: ["Again", "Hard", "Good", "Easy"][i],
        due: dueMs(repeatRecord[rating].card.due),
      }),
    );

    return { ...resp, options, notes: resp.notes ?? "" };
  }
  async function saveQueryNote(req: Request, options?: { params?: Record<string, string> }) {
    const params = getParams(req, options);
    if (params.id) {
      const id = params.id;
      return await FSRSNotes.aggregate([
        { $set: { _id: { $toString: "$_id" } } },
        { $match: { _id: id } },
      ]).next();
    }
    const { url, title } = getQuery(req, options);
    return saveNote({ url, title: title ?? undefined });
  }
  async function getQueryNote(req: Request, options?: { params?: Record<string, string> }) {
    const params = getParams(req, options);
    const url = params["url"];
    const id = params["id"];

    if (!id && !url) {
      DIE("no query");
    }

    const byMatch = async (match: Record<string, unknown>) =>
      (await FSRSNotes.aggregate([
        { $set: { _id: { $toString: "$_id" } } },
        { $match: match },
      ]).next()) as WithId<FSRSNote> | null;

    try {
      const found = id ? await byMatch({ _id: id }) : await byMatch({ url: url! });
      // Fall back from a stale id to the url. A note id is not stable: a row
      // deleted and re-created by `addNote` comes back with a fresh uuid, so a
      // dialog holding the old one asked to delete a note that no longer
      // existed and got "note not found" — the local tombstone was written and
      // the cloud row stayed live, which is divergence with no error shown.
      // The url is what the user actually means by "this card".
      if (!found && id && url) return await byMatch({ url });
      return found as WithId<FSRSNote>;
    } catch (err) {
      DIE(`Database query failed. ID: ${id || "none"}, URL: ${url || "none"}`);
    }
  }
  function getParams(req: Request, options: { params?: Record<string, string> } | undefined) {
    return Object.fromEntries([
      ...(options?.params ? Object.entries(options.params) : []),
      ...new URL(req.url).searchParams.entries(),
    ]);
  }

  function getQuery(req: Request, options: { params?: Record<string, string> } | undefined) {
    const params = getParams(req, options);
    if (!params.url) {
      DIE("no url");
    }
    return {
      url: params.url,
      title: params.title,
    };
  }

  async function saveNote({
    url,
    title,
    restore,
  }: {
    url: string;
    title?: string;
    restore?: boolean;
  }) {
    let normalized;
    try {
      normalized = normalizeUrl(url);
    } catch (err) {
      DIE(`Failed to normalize URL: ${url}`);
    }

    const cleaned = title ? await capturedTitle(title, normalized) : undefined;

    let result;
    try {
      result = await FSRSNotes.findOneAndUpdate(
        { url: normalized },
        {
          $setOnInsert: { card: createEmptyCard(), url: normalized, hlc: newServerHLC() },
          $set: { ...(cleaned && { title: cleaned }) },
        },
        { upsert: true, returnDocument: "after", ...(restore ? { restore: true } : {}) },
      );
    } catch (err) {
      DIE(`Database operation failed for saveNote: ${normalized}`);
    }

    if (!result) {
      DIE(`Failed to save note: ${normalized}`);
    }

    // $setOnInsert only applies on insert — a pre-existing document written
    // before the card field existed comes back without one, and
    // fsrsConfig.repeat(result.card) would crash reading 'state'. Heal it.
    if (!result.card) {
      const fixed = await FSRSNotes.findOneAndUpdate(
        { url: normalized, card: { $exists: false } },
        { $set: { card: createEmptyCard() } },
        { returnDocument: "after" },
      );
      result = fixed ?? { ...result, card: createEmptyCard() };
    }

    return result;
  }

  const url = new URL(req.url, "http://localhost");
  const path = `${req.method} ${url.pathname}${url.search}`;
  // Method and path only: the query holds card urls and titles.
  console.log(`${req.method} ${url.pathname}`);
  // A GET that changes cards, from another site's link or redirect or from a
  // sibling *.lianki.com host, is refused (CSRF: those are how a SameSite=Lax
  // session cookie rides along). Same-origin fetches, the userscript and API
  // tokens never look like this.
  if (req.method === "GET" && isMutatingGet(url.pathname) && offSiteWritingGet(req))
    return new Response("This link changes your cards; open it from Lianki itself.\n", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
    });
  for (const [pattern, fn] of Object.entries(routes).toReversed()) {
    const m = path.match(pattern);
    if (m)
      return fn(req, { params: m.groups ?? {} }).catch((error) => {
        // Plain text: the message can carry a url or title from the query.
        return new Response(`Error: ${String(error.message ?? error)}\n`, {
          status: 500,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "x-content-type-options": "nosniff",
          },
        });
      });
  }
  return new Response("404", { status: 404 });
};
