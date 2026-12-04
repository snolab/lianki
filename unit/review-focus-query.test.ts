import { describe, expect, test, beforeEach } from "bun:test";
import { createEmptyCard } from "ts-fsrs";
import { createTestD1, type TestD1Database } from "@/lib/d1/testDb";
import { testSchema } from "@/lib/d1/testSchema";
import type { D1Like } from "@/lib/d1/types";
import { FsrsNotesD1Repo } from "@/lib/repos/fsrsNotesD1";
import { D1FsrsCollection } from "@/app/fsrsNotesD1Collection";
import { buildNextDueQuery } from "@/app/fsrs-helpers";
import { focusMatches, focusTermRegexes, type Focus } from "@lianki/core/reviewFocus";
import type { FSRSNote } from "@/app/fsrs";

/**
 * The focus filter as the SERVER applies it.
 *
 * Driven through the real D1 collection rather than the pure matcher, because
 * the gap that would bite is backend-specific: `applyQuery` has to be taught
 * every operator, and an unhandled one is silently dropped — a focus that
 * works on Mongo and matches everything on D1 is worse than no focus.
 */
const SCHEMA = testSchema();
const EMAIL = "user@example.com";

let d1: TestD1Database;
let repo: FsrsNotesD1Repo;
let notes: D1FsrsCollection;

const DUE = new Date(Date.now() - 60_000);
const focus = (query: string): Focus => ({ query, until: null });

async function seed(rows: Array<{ url: string; title?: string }>) {
  for (const r of rows) {
    const card = { ...createEmptyCard(), due: DUE };
    await repo.upsert({ url: r.url, title: r.title, card, log: [] } as unknown as FSRSNote);
  }
}

beforeEach(() => {
  d1 = createTestD1(SCHEMA);
  repo = new FsrsNotesD1Repo(d1 as unknown as D1Like, EMAIL);
  notes = new D1FsrsCollection(d1 as unknown as D1Like, EMAIL);
});

describe("next due with a focus", () => {
  beforeEach(async () => {
    await seed([
      { url: "https://www.youtube.com/watch?v=p1", title: "Piano tutorial: Chopin" },
      { url: "https://www.youtube.com/watch?v=g1", title: "Guitar basics" },
      { url: "https://doc.rust-lang.org/book", title: "Ownership" },
    ]);
  });

  test("returns only a matching card", async () => {
    const q = buildNextDueQuery([], undefined, focusTermRegexes(focus("piano")));
    const found = await notes.findOne(q);
    expect(found?.title).toBe("Piano tutorial: Chopin");
  });

  test("matches on the title, which is where 'piano' actually lives", async () => {
    // The youtube url carries no topic at all, so a url-only filter would
    // return nothing and look like "no cards due".
    const q = buildNextDueQuery([], undefined, focusTermRegexes(focus("chopin")));
    expect((await notes.findOne(q))?.url).toContain("v=p1");
  });

  test("matches on the url, so a domain works as a filter", async () => {
    const q = buildNextDueQuery([], undefined, focusTermRegexes(focus("rust-lang")));
    expect((await notes.findOne(q))?.title).toBe("Ownership");
  });

  test("a focus matching nothing returns nothing, rather than everything", async () => {
    // The silent-drop failure mode: an operator applyQuery does not understand
    // disappears, and the filter becomes a no-op.
    const q = buildNextDueQuery([], undefined, focusTermRegexes(focus("kazoo")));
    expect(await notes.findOne(q)).toBeNull();
  });

  test("every term must match, not any", async () => {
    expect(
      await notes.findOne(
        buildNextDueQuery([], undefined, focusTermRegexes(focus("piano chopin"))),
      ),
    ).not.toBeNull();
    expect(
      await notes.findOne(
        buildNextDueQuery([], undefined, focusTermRegexes(focus("piano mozart"))),
      ),
    ).toBeNull();
  });

  test("words split between url and title match on the server as they do locally", async () => {
    // Review of #1193: "piano" only in the url, "Jazz" only in the title.
    const card = { url: "https://yt.test/piano-lesson", title: "Jazz standards" };
    await seed([card]);
    const f = focus("piano jazz");
    expect(focusMatches(f, card)).toBe(true);
    const found = await notes.findOne(buildNextDueQuery([], undefined, focusTermRegexes(f)));
    expect(found?.url).toBe(card.url);
  });

  test("no focus still returns a card", async () => {
    expect(await notes.findOne(buildNextDueQuery([], undefined, undefined))).not.toBeNull();
  });

  test("focus composes with the exclusions it sits beside", async () => {
    await seed([{ url: "https://www.youtube.com/watch?v=p2", title: "Piano scales" }]);
    const q = buildNextDueQuery(
      [],
      "https://www.youtube.com/watch?v=p1",
      focusTermRegexes(focus("piano")),
    );
    const found = await notes.findOne(q);
    expect(found?.url).toContain("v=p2");
  });

  test("a card not yet due stays out, focus or not", async () => {
    d1 = createTestD1(SCHEMA);
    repo = new FsrsNotesD1Repo(d1 as unknown as D1Like, EMAIL);
    notes = new D1FsrsCollection(d1 as unknown as D1Like, EMAIL);
    const future = { ...createEmptyCard(), due: new Date(Date.now() + 86_400_000) };
    await repo.upsert({
      url: "https://yt.test/later",
      title: "Piano later",
      card: future,
      log: [],
    } as unknown as FSRSNote);
    expect(
      await notes.findOne(buildNextDueQuery([], undefined, focusTermRegexes(focus("piano")))),
    ).toBeNull();
  });
});
