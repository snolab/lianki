import { beforeEach, describe, expect, test } from "bun:test";
import { testSchema } from "@/lib/d1/testSchema";
import { createTestD1, type TestD1Database } from "@/lib/d1/testDb";
import {
  handleImportJobs,
  handleWordImport,
  importAnyOn,
  type WordImportDeps,
} from "@/lib/import/words-handler";
import { isEntrySource } from "@/lib/words/entry-list";
import { FLAGS } from "@/lib/flags";

// docs/import-material.md, M1: POST /api/import/words and GET /api/import/jobs.

const SCHEMA = testSchema();
const EMAIL = "u@example.com";
let d1: TestD1Database;
let deps: WordImportDeps;
beforeEach(() => {
  d1 = createTestD1(SCHEMA);
  // The owner: has `import.any` with the flag on or off (lib/import/words-handler.ts, importAnyOn).
  deps = { user: { email: EMAIL }, owner: true, flags: {}, db: d1 };
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://lianki.com/api/import/words", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://lianki.com",
      host: "lianki.com",
      ...headers,
    },
    body: JSON.stringify(body),
  });

const haveCard = async (term: string) => {
  await d1
    .prepare(
      `INSERT INTO word_lists (email, id, name, lang, source, created_at, updated_at)
       VALUES (?, 'l0', 'Old', 'en', 'en-1k', 'x', 'x') ON CONFLICT DO NOTHING`,
    )
    .bind(EMAIL)
    .run();
  await d1
    .prepare(
      `INSERT INTO word_cards (email, list_id, term, back, card, card_due, reps, updated_at)
       VALUES (?, 'l0', ?, '', '{}', 'x', 1, 'x')`,
    )
    .bind(EMAIL, term)
    .run();
};

const TEXT =
  "Word,Meaning\napple,a fruit\nBanana,a long fruit\napple,again\n,nothing\ncherry,red\n";

describe("the gate", () => {
  test("the owner: on with the flag on or off", () => {
    expect(importAnyOn({ "import.any": true }, true)).toBe(true);
    expect(importAnyOn({ "import.any": false }, true)).toBe(true);
    expect(importAnyOn({}, true)).toBe(true);
    expect(importAnyOn(null, true)).toBe(true);
  });

  test("anyone else: only with the flag on", () => {
    expect(importAnyOn({ "import.any": true }, false)).toBe(true);
    expect(importAnyOn({ "import.any": false }, false)).toBe(false);
    expect(importAnyOn({}, false)).toBe(false);
    expect(importAnyOn(undefined, false)).toBe(false);
  });

  test("the flag has no audience: on, it reaches every user", () => {
    expect((FLAGS["import.any"] as { audience?: string }).audience).toBeUndefined();
  });

  test("not the owner, flag off: 404, nothing written", async () => {
    for (const flags of [{ "import.any": false }, {}]) {
      for (const step of ["preview", "commit"]) {
        const r = await handleWordImport(post({ step, text: TEXT, name: "X", lang: "en" }), {
          ...deps,
          owner: false,
          flags,
        });
        expect(r.status).toBe(404);
      }
    }
    const lists = await d1.prepare("SELECT COUNT(*) AS n FROM word_lists").first<{ n: number }>();
    expect(lists!.n).toBe(0);
  });

  test("the owner, flag off: the preview answers", async () => {
    const r = await handleWordImport(post({ step: "preview", text: TEXT }), deps);
    expect(r.status).toBe(200);
  });

  test("signed out: 401; cross-site: 403", async () => {
    expect(
      (await handleWordImport(post({ step: "preview", text: TEXT }), { ...deps, user: null }))
        .status,
    ).toBe(401);
    const cross = post({ step: "preview", text: TEXT }, { origin: "https://evil.example" });
    expect((await handleWordImport(cross, deps)).status).toBe(403);
  });
});

describe("preview", () => {
  test("counts new, already have and skipped", async () => {
    await haveCard("banana");
    const r = await handleWordImport(
      post({ step: "preview", text: TEXT, fileName: "fruit.csv" }),
      deps,
    );
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b).toMatchObject({ format: "csv", header: true, fresh: 2, have: 1, skipped: 2 });
    expect(b.sample.map((s: { term: string }) => s.term)).toEqual(["apple", "cherry"]);
  });

  test("clear errors: empty, binary, too large", async () => {
    const empty = await handleWordImport(post({ step: "preview", text: "\n\n" }), deps);
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe("empty");
    const bin = await handleWordImport(post({ step: "preview", text: "PK\u0000\u0000" }), deps);
    expect((await bin.json()).error).toBe("binary");
    const big = await handleWordImport(
      post({ step: "preview", text: "a".repeat(1_000_001) }),
      deps,
    );
    expect(big.status).toBe(413);
  });
});

describe("commit", () => {
  test("makes a list of the new words only, and a done job", async () => {
    await haveCard("banana");
    const r = await handleWordImport(
      post({ step: "commit", text: TEXT, fileName: "fruit.csv", name: "fruit", lang: "en" }),
      deps,
    );
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b).toMatchObject({ added: 2, have: 1, skipped: 2 });
    const list = await d1
      .prepare("SELECT name, lang, source FROM word_lists WHERE email = ? AND id = ?")
      .bind(EMAIL, b.listId)
      .first<{ name: string; lang: string; source: string }>();
    expect(list).toEqual({ name: "fruit", lang: "en", source: `import:${b.jobId}` });
    expect(isEntrySource(list!.source)).toBe(true);
    const { results } = await d1
      .prepare("SELECT term, back FROM word_list_entries WHERE list_id = ? ORDER BY position")
      .bind(b.listId)
      .all();
    expect(results).toEqual([
      { term: "apple", back: "a fruit" },
      { term: "cherry", back: "red" },
    ]);

    const jobs = await (await handleImportJobs(deps)).json();
    expect(jobs.jobs).toHaveLength(1);
    expect(jobs.jobs[0]).toMatchObject({
      id: b.jobId,
      kind: "wordlist",
      name: "fruit.csv",
      status: "done",
      result_ref: b.listId,
    });
    expect(JSON.parse(jobs.jobs[0].note)).toEqual({ added: 2, have: 1, skipped: 2 });
  });

  test("importing the same file again adds nothing", async () => {
    const body = { step: "commit", text: TEXT, name: "fruit", lang: "en" };
    expect((await handleWordImport(post(body), deps)).status).toBe(200);
    const again = await handleWordImport(post(body), deps);
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "nothing-new", have: 3 });
  });

  test("a bad language code is refused", async () => {
    const r = await handleWordImport(
      post({ step: "commit", text: TEXT, name: "x", lang: "<script>" }),
      deps,
    );
    expect(r.status).toBe(400);
  });

  test("jobs are the user's own", async () => {
    await handleWordImport(post({ step: "commit", text: TEXT, name: "fruit", lang: "en" }), deps);
    const other = await (
      await handleImportJobs({ ...deps, user: { email: "other@example.com" } })
    ).json();
    expect(other.jobs).toEqual([]);
  });
});

describe("refusals and failures", () => {
  test("no D1: 503; a declared body over the cap: 413; not JSON or the wrong shape: 400", async () => {
    expect(
      (await handleWordImport(post({ step: "preview", text: TEXT }), { ...deps, db: null })).status,
    ).toBe(503);
    const big = post({ step: "preview", text: TEXT }, { "content-length": String(10_000_000) });
    expect((await handleWordImport(big, deps)).status).toBe(413);
    const notJson = new Request("https://lianki.com/api/import/words", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://lianki.com",
        host: "lianki.com",
      },
      body: "{nope",
    });
    expect((await handleWordImport(notJson, deps)).status).toBe(400);
    expect((await handleWordImport(post({ step: "other" }), deps)).status).toBe(400);
  });

  test("too many requests: 429 with retry-after", async () => {
    const d = { ...deps, user: { email: "rate@example.com" } };
    let last: Response | null = null;
    for (let i = 0; i < 61; i++)
      last = await handleWordImport(post({ step: "preview", text: "a" }), d);
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("a write that fails: 500, the job failed, no list left behind", async () => {
    await d1.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON word_list_entries BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    const r = await handleWordImport(
      post({ step: "commit", text: TEXT, name: "fruit", lang: "en" }),
      deps,
    );
    expect(r.status).toBe(500);
    const job = await d1.prepare("SELECT status, note, result_ref FROM import_jobs").first();
    expect(job).toEqual({ status: "failed", note: "write-failed", result_ref: null });
    const lists = await d1.prepare("SELECT COUNT(*) AS n FROM word_lists").first<{ n: number }>();
    expect(lists!.n).toBe(0);
  });

  test("jobs: signed out 401, flag off 404, no D1 an empty list", async () => {
    expect((await handleImportJobs({ ...deps, user: null })).status).toBe(401);
    expect((await handleImportJobs({ ...deps, owner: false })).status).toBe(404);
    expect((await handleImportJobs({ ...deps, owner: false, flags: {} })).status).toBe(404);
    expect((await handleImportJobs({ ...deps, flags: {} })).status).toBe(200);
    expect(await (await handleImportJobs({ ...deps, db: null })).json()).toEqual({ jobs: [] });
  });
});

describe("explicit CSV formats", () => {
  const text =
    "原序号,中文句译,英文词条,中文词义,英文例句,原词条\n1,它发光。,lamp,灯,It glows.,ignored";
  const commit = (mode: string, source = text) =>
    handleWordImport(post({ step: "commit", text: source, name: mode, lang: "en", mode }), deps);

  test("bilingual and word-only lists keep their own entries; repeating a file reopens its list", async () => {
    const a = await (await commit("bilingual")).json();
    const b = await (await commit("word-only")).json();
    expect(a.added).toBe(1);
    expect(b.added).toBe(1);
    expect(a.listId).not.toBe(b.listId);
    expect(await (await commit("bilingual")).json()).toMatchObject({
      listId: a.listId,
      reused: true,
    });
    const entry = (id: string) =>
      d1
        .prepare("SELECT term,back,ex,ex_tr FROM word_list_entries WHERE list_id=?")
        .bind(id)
        .first();
    expect(await entry(a.listId)).toEqual({
      term: "lamp",
      back: "灯",
      ex: "It glows.",
      ex_tr: "它发光。",
    });
    expect(await entry(b.listId)).toEqual({ term: "lamp", back: "灯", ex: null, ex_tr: null });
  });

  test("missing, duplicated, empty and oversized required fields stop before writing", async () => {
    for (const [src, field, line] of [
      [text.replace("中文句译,", "原译,"), "中文句译", 1],
      [text.replace("原词条", "英文词条"), "英文词条", 1],
      [text.replace("它发光。", ""), "中文句译", 2],
      [text.replace("It glows.", "a".repeat(501)), "英文例句", 2],
    ] as const) {
      const r = await commit("bilingual", src);
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ error: "invalid-fixed-csv", field, line });
    }
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 0 },
    );
  });
});
