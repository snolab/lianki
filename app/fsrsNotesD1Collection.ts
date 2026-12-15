// A D1-backed object implementing the small subset of the MongoDB Collection
// API that app/fsrs.ts uses. This lets the FSRS handler run unchanged against
// either backend — only the collection object differs.
//
// It deliberately handles ONLY the fixed set of query / update shapes the
// handler produces, not arbitrary MongoDB queries.

import { createEmptyCard, type Card, type ReviewLog } from "ts-fsrs";
import type { D1Like } from "@/lib/d1/types";
import { FsrsNotesD1Repo, type StoredNote } from "@/lib/repos/fsrsNotesD1";
import type { FSRSNote } from "@/lib/core/fsrsNote";
import type { HLC } from "./fsrs-helpers";

/** Document shape the handler expects — FSRSNote plus a string `_id`. */
export type FsrsDoc = FSRSNote & { _id: string };

function toDoc(n: StoredNote): FsrsDoc {
  const { id, ...note } = n;
  return { ...note, _id: id };
}

type AnyQuery = Record<string, unknown>;

/** Does a note pass the `url` constraints of a query ($ne/$nin/$not/$regex, or exact)? */
function urlMatches(url: string | undefined, urlCond: unknown): boolean {
  if (urlCond == null) return true;
  if (typeof urlCond === "string") return url === urlCond;
  if (typeof urlCond === "object") {
    const c = urlCond as Record<string, unknown>;
    if (!url) return false; // $exists:true / $ne:null
    if (Array.isArray(c.$nin) && c.$nin.includes(url)) return false;
    if (c.$not instanceof RegExp && c.$not.test(url)) return false;
    // The same-host preference (sameHostQuery). An operator this filter does not
    // know is silently dropped, which here would mean "prefer this host" quietly
    // becoming "any host" on one backend only.
    if (c.$regex instanceof RegExp && !c.$regex.test(url)) return false;
  }
  return true;
}

/** Apply the handler's query shapes to an in-memory note list. */
type OrClauses = Array<Record<string, { $regex?: RegExp }>>;

/** A `$or` of `{ url|title: { $regex } }` clauses; none given passes. */
function orPasses(n: StoredNote, or: OrClauses | undefined): boolean {
  if (!Array.isArray(or) || or.length === 0) return true;
  return or.some((clause) => {
    for (const [field, cond] of Object.entries(clause)) {
      const re = cond?.$regex;
      if (!(re instanceof RegExp)) continue;
      const value = field === "url" ? n.url : field === "title" ? n.title : undefined;
      if (typeof value === "string" && re.test(value)) return true;
    }
    return false;
  });
}

function applyQuery(notes: StoredNote[], query: AnyQuery): StoredNote[] {
  const dueCond = query["card.due"] as { $lte?: Date } | undefined;
  const now = Date.now();
  return notes.filter((n) => {
    if (
      dueCond?.$lte != null &&
      new Date(n.card.due).getTime() > new Date(dueCond.$lte).getTime()
    ) {
      return false;
    }
    if ("url" in query && !urlMatches(n.url, query.url)) return false;
    // Review focus (buildNextDueQuery's `include`): `$and` of `$or`s over url
    // and title. Mongo evaluates them natively; this filter has to be taught
    // each shape it is given, and the comment on urlMatches applies doubly
    // here — an unhandled operator is silently dropped, which would make a
    // focus filter work on Mongo and quietly match everything on D1.
    const and = query.$and as Array<{ $or?: OrClauses }> | undefined;
    if (Array.isArray(and) && !and.every((c) => orPasses(n, c.$or))) return false;
    if (!orPasses(n, query.$or as OrClauses | undefined)) return false;
    return true;
  });
}

export class D1FsrsCollection {
  private readonly repo: FsrsNotesD1Repo;
  constructor(db: D1Like, email: string) {
    this.repo = new FsrsNotesD1Repo(db, email);
  }

  private async candidates(query: AnyQuery): Promise<StoredNote[]> {
    // Start from the smallest superset we can: the due-only list when the query
    // bounds card.due with `$lte`, otherwise every note. Note `$exists` (used by
    // the list page to mean "all notes") must NOT take the due path — that would
    // drop not-yet-due cards. applyQuery re-applies any `$lte` precisely.
    const dueCond = query["card.due"] as { $lte?: Date } | undefined;
    const all =
      dueCond?.$lte != null
        ? // "oldest" pins ORDER BY card_due ASC, which is the invariant the rest
          // of this class is built on (see find/findOne below). Omitting it took
          // listDue's default, and when DEFAULT_REVIEW_ORDER became "newest" the
          // rows arrived DESC while find/findOne still reversed them as if they
          // were ASC — inverting the next card for BOTH settings on D1. The
          // caller's requested direction is applied in memory, so the SQL order
          // here only has to be the one this file documents.
          await this.repo.listDue(new Date(dueCond.$lte), Number.MAX_SAFE_INTEGER, "oldest")
        : await this.repo.listAll();
    return applyQuery(all, query);
  }

  // Chainable cursor covering the handler's `.toArray()` plus the list page's
  // `.sort({ "card.due": ±1 }).skip(n).limit(n)` usage. Rows arrive card_due
  // ascending from the repo; we reverse/slice in memory to match.
  find(query: AnyQuery = {}, options: { limit?: number; sort?: Record<string, 1 | -1> } = {}) {
    let skipN = 0;
    let limitN = options.limit;
    let sortDir: 1 | -1 = (options.sort?.["card.due"] as 1 | -1) ?? 1;

    const compute = () =>
      this.candidates(query).then((rows) => {
        let docs = rows.map(toDoc); // candidates() yields card_due ascending
        if (sortDir === -1) docs = docs.reverse();
        if (skipN) docs = docs.slice(skipN);
        if (limitN != null) docs = docs.slice(0, limitN);
        return docs;
      });

    const cursor = {
      sort(spec: Record<string, 1 | -1>) {
        if (spec?.["card.due"] != null) sortDir = spec["card.due"];
        return cursor;
      },
      skip(n: number) {
        skipN = n;
        return cursor;
      },
      limit(n: number) {
        limitN = n;
        return cursor;
      },
      toArray: () => compute(),
      async *[Symbol.asyncIterator]() {
        for (const r of await compute()) yield r;
      },
    };
    return cursor;
  }

  // `options` is not decoration: the next-card handlers pass
  // `{ sort: NEXT_DUE_SORT }`, and ignoring it here would leave the D1 backend
  // serving the oldest due card while Mongo served the newest — the same app
  // behaving differently per backend, with nothing in the caller to show why.
  async findOne(
    query: AnyQuery = {},
    options: { sort?: Record<string, 1 | -1> } = {},
  ): Promise<FsrsDoc | null> {
    if (typeof query.url === "string" && Object.keys(query).length === 1) {
      const n = await this.repo.getByUrl(query.url);
      return n ? toDoc(n) : null;
    }
    const rows = await this.candidates(query); // card_due ascending
    if (rows.length === 0) return null;
    const sortDir = options.sort?.["card.due"] ?? 1;
    return toDoc(sortDir === -1 ? rows[rows.length - 1]! : rows[0]!);
  }

  async countDocuments(query: AnyQuery = {}): Promise<number> {
    if (Object.keys(query).length === 0) return this.repo.countAll();
    if (query["card.due"] && Object.keys(query).length === 1) {
      return this.repo.countDue(new Date());
    }
    return (await this.candidates(query)).length;
  }

  aggregate(pipeline: AnyQuery[]) {
    // Only the handler's `[{$set:{_id:toString}},{$match:{_id|url}}]` shape.
    const match = (pipeline.find((s) => "$match" in s)?.$match ?? {}) as Record<string, unknown>;
    const repo = this.repo;
    return {
      async next(): Promise<FsrsDoc | null> {
        if (typeof match._id === "string") {
          const n = await repo.getById(match._id);
          return n ? toDoc(n) : null;
        }
        if (typeof match.url === "string") {
          const n = await repo.getByUrl(match.url);
          return n ? toDoc(n) : null;
        }
        return null;
      },
    };
  }

  async deleteOne(filter: { url: string }): Promise<{ deletedCount: number }> {
    const existed = await this.repo.getByUrl(filter.url);
    await this.repo.delete(filter.url);
    return { deletedCount: existed ? 1 : 0 };
  }

  async findOneAndUpdate(
    filter: { url: string },
    update: {
      $set?: Partial<FSRSNote>;
      $push?: { log: ReviewLog };
      $setOnInsert?: Partial<FSRSNote>;
    },
    /**
     * `restore: true` is an explicit "give me this card back" — it revives a
     * tombstoned url regardless of clocks. Without it the add path refuses to
     * revive anything, which is what stops a page visit undoing a deletion.
     */
    opts: { restore?: boolean } = {},
  ): Promise<FsrsDoc | null> {
    const existing = await this.repo.getByUrl(filter.url);

    // Review: $set card + hlc, $push a log entry.
    if (update.$push?.log) {
      const log = [...(existing?.log ?? []), update.$push.log];
      const note: FSRSNote = {
        url: filter.url,
        title: existing?.title,
        notes: existing?.notes,
        speedMarkers: existing?.speedMarkers,
        deviceId: existing?.deviceId,
        card: (update.$set?.card ?? existing?.card) as Card,
        hlc: update.$set?.hlc as HLC | undefined,
        log,
      };
      const id = await this.repo.upsert(note, existing?.id);
      return toDoc({ ...note, id });
    }

    // saveNote: $setOnInsert card/url/hlc, $set title.
    const ins = update.$setOnInsert ?? {};
    if (existing) {
      if (update.$set?.title && update.$set.title !== existing.title) {
        const { id, ...note } = existing;
        await this.repo.upsert({ ...note, title: update.$set.title }, id);
        return toDoc({ ...existing, title: update.$set.title });
      }
      // Backfill: legacy docs written before the card field existed (saveNote
      // path — matches Mongo's `card: { $exists: false }` heal).
      if (update.$set?.card && !existing.card) {
        const { id, ...note } = existing;
        await this.repo.upsert({ ...note, card: update.$set.card }, id);
        return toDoc({ ...existing, card: update.$set.card });
      }
      return toDoc(existing);
    }
    const note: FSRSNote = {
      url: filter.url,
      card: (ins.card ?? createEmptyCard()) as Card,
      hlc: ins.hlc as HLC | undefined,
      log: [],
      ...(update.$set?.title ? { title: update.$set.title } : {}),
    };
    // `resurrect: false`: this branch is the ADD path (saveNote / addNote),
    // which fires on merely opening the dialog. `existing` is null for a
    // tombstoned url because every read filters them out, so without this the
    // fresh `$setOnInsert` HLC would outrank the tombstone and revive a card
    // the user deleted — the exact bug tombstones were added to prevent, one
    // layer up from the guard in the repo.
    const id = await this.repo.upsert(note, undefined, {
      resurrect: opts.restore === true ? true : false,
    });
    return toDoc({ ...note, id });
  }

  async updateOne(
    filter: { url: string },
    update: { $set: Partial<FSRSNote> & { url?: string } },
  ): Promise<{ matchedCount: number }> {
    const set = update.$set;

    // Rename: $set.url with a different filter.url.
    if (typeof set.url === "string") {
      const existing = await this.repo.getByUrl(filter.url);
      if (!existing) return { matchedCount: 0 };
      await this.repo.updateUrl(filter.url, set.url);
      return { matchedCount: 1 };
    }

    const existing = await this.repo.getByUrl(filter.url);

    // speedMarkers: upsert (the Mongo route used upsert:true).
    if (set.speedMarkers !== undefined) {
      const base: FSRSNote = existing
        ? (() => {
            const { id: _id, ...n } = existing;
            return n;
          })()
        : // No card, as Mongo's upsert created none: watching a video must
          // not enqueue it for review (it would be due immediately).
          ({ url: filter.url, log: [] } as unknown as FSRSNote);
      await this.repo.upsert({ ...base, speedMarkers: set.speedMarkers }, existing?.id);
      return { matchedCount: 1 };
    }

    // Plain field patch (notes / title), as PATCH /api/fsrs/notes sends.
    const patch: Partial<FSRSNote> = {};
    if (set.notes !== undefined) patch.notes = set.notes;
    if (set.title !== undefined) patch.title = set.title;
    if (Object.keys(patch).length) {
      if (!existing) return { matchedCount: 0 };
      const { id, ...n } = existing;
      await this.repo.upsert({ ...n, ...patch }, id);
      return { matchedCount: 1 };
    }

    return { matchedCount: 0 };
  }
}
