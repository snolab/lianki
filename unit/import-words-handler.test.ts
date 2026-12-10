import { beforeEach, describe, expect, test } from "bun:test";
import { testSchema } from "@/lib/d1/testSchema";
import { createTestD1, type TestD1Database } from "@/lib/d1/testDb";
import {
  STALE_WRITING_MS,
  handleImportJobs,
  handleWordImport,
  importAnyOn,
  type WordImportDeps,
} from "@/lib/import/words-handler";
import { termKey } from "@/lib/import/wordlist";
import { WordsD1Repo } from "@/lib/repos/wordsD1";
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

  test("bilingual lists keep the import:bilingual: source prefix for ExampleSlip isolation", async () => {
    const a = await (await commit("bilingual")).json();
    const b = await (await commit("word-only")).json();
    const rowA = await d1
      .prepare("SELECT source FROM word_lists WHERE id=?")
      .bind(a.listId)
      .first<{ source: string }>();
    const rowB = await d1
      .prepare("SELECT source FROM word_lists WHERE id=?")
      .bind(b.listId)
      .first<{ source: string }>();
    expect(rowA?.source.startsWith("import:bilingual:")).toBe(true);
    expect(isEntrySource(rowA?.source)).toBe(true);
    expect(rowB?.source.startsWith("import:")).toBe(true);
    expect(rowB?.source.startsWith("import:bilingual:")).toBe(false);
  });

  test("invalid duplicate row fails preview and commit before duplicate skipping or writing", async () => {
    const badDup = `${text}\n2,,Lamp,灯,It glows again.,Lamp`;
    for (const step of ["preview", "commit"] as const) {
      const r = await handleWordImport(
        post({ step, text: badDup, name: "dup", lang: "en", mode: "bilingual" }),
        deps,
      );
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({
        error: "invalid-fixed-csv",
        field: "中文句译",
        line: 3,
        reason: "empty",
      });
    }
    const validDup = `${text}\n2,另一种译文。,Lamp,灯光,It glows brightly.,Lamp`;
    const ok = await commit("bilingual", validDup);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ added: 1, skipped: 1 });
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
  });

  test("active writing rejects concurrency while stale writing recovers post-createList without double writes", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T00:00:00.000Z");

    // 1) Simulate a worker crash after createList with result_ref missing (partial entry present).
    let pauseFirst!: () => void;
    const firstAtBatch = new Promise<void>((resolve) => {
      pauseFirst = resolve;
    });
    let releaseFirst!: () => void;
    const gateFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let failFirst = false;
    const racingDb: Pick<TestD1Database, "prepare" | "batch" | "exec"> = {
      prepare: (q) => d1.prepare(q),
      exec: (q) => d1.exec(q),
      batch: async (stmts) => {
        pauseFirst();
        await gateFirst;
        if (failFirst) throw new Error("simulated late crash");
        return d1.batch(stmts);
      },
    };

    const firstReq = handleWordImport(
      post({ step: "commit", text: multi, name: "recover", lang: "en", mode: "bilingual" }),
      { ...deps, db: racingDb, now: () => t0 },
    );
    await firstAtBatch;

    // Fresh retry within STALE_WRITING_MS must see 409 import-in-progress.
    const withinWindow = await handleWordImport(
      post({ step: "commit", text: multi, name: "recover", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => new Date(t0.getTime() + STALE_WRITING_MS - 1000) },
    );
    expect(withinWindow.status).toBe(409);
    expect(await withinWindow.json()).toEqual({ error: "import-in-progress" });

    // Remove result_ref + insert one partial entry to mimic interruption mid-sync with null result_ref.
    const created = await d1
      .prepare("SELECT id, source FROM word_lists WHERE email=?")
      .bind(EMAIL)
      .first<{ id: string; source: string }>();
    expect(created?.id).toBeTruthy();
    await d1.prepare("UPDATE import_jobs SET result_ref=NULL WHERE email=?").bind(EMAIL).run();

    // Retry past STALE_WRITING_MS recovers via source, reuses the single list, and finishes cleanly.
    const tStale = new Date(t0.getTime() + STALE_WRITING_MS + 1000);
    const recovered = await handleWordImport(
      post({ step: "commit", text: multi, name: "recover", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => tStale },
    );
    expect(recovered.status).toBe(200);
    const recoveredBody = await recovered.json();
    expect(recoveredBody).toMatchObject({ listId: created!.id, added: 2 });
    expect(recoveredBody.reused).toBeUndefined();

    // Unpause late writer with failure -> must NOT delete recovered list or overwrite done job.
    failFirst = true;
    releaseFirst();
    const lateRes = await firstReq;
    expect(lateRes.status).toBe(500);
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
    expect(
      await d1.prepare("SELECT count(*) AS n FROM word_list_entries").first<{ n: number }>(),
    ).toEqual({ n: 2 });
    expect(
      await d1
        .prepare("SELECT status, result_ref FROM import_jobs")
        .first<{ status: string; result_ref: string | null }>(),
    ).toEqual({
      status: "done",
      result_ref: created!.id,
    });

    // Repeat commit now reopens the completed list cleanly.
    const repeat = await (await commit("bilingual", multi)).json();
    expect(repeat).toMatchObject({ listId: created!.id, reused: true });
  });

  test("stale writing with result_ref and partial entries recovers once; late finisher returns 409", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T01:00:00.000Z");

    let pauseFirst!: () => void;
    const firstAtBatch = new Promise<void>((resolve) => {
      pauseFirst = resolve;
    });
    let releaseFirst!: () => void;
    const gateFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const racingDb: Pick<TestD1Database, "prepare" | "batch" | "exec"> = {
      prepare: (q) => d1.prepare(q),
      exec: (q) => d1.exec(q),
      batch: async (stmts) => {
        pauseFirst();
        await gateFirst;
        return d1.batch(stmts);
      },
    };

    const firstReq = handleWordImport(
      post({ step: "commit", text: multi, name: "recover-2", lang: "en", mode: "bilingual" }),
      { ...deps, db: racingDb, now: () => t0 },
    );
    await firstAtBatch;

    const jobRow = await d1
      .prepare("SELECT id, result_ref FROM import_jobs WHERE email=?")
      .bind(EMAIL)
      .first<{ id: string; result_ref: string | null }>();
    expect(jobRow?.result_ref).toBeTruthy();

    // Seed 1 partial entry BEFORE stale recovery to simulate partial entries left from crash.
    await d1
      .prepare(
        `INSERT INTO word_list_entries (email, list_id, key, position, term, back, ex, ex_tr, updated_at)
         VALUES (?, ?, ?, 0, 'lamp', '灯', 'It glows.', '它发光。', ?)`,
      )
      .bind(EMAIL, jobRow!.result_ref, termKey("lamp"), t0.toISOString())
      .run();

    const recovered = await handleWordImport(
      post({ step: "commit", text: multi, name: "recover-2", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => new Date(t0.getTime() + STALE_WRITING_MS + 1000) },
    );
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ listId: jobRow!.result_ref });

    // Late writer finishes batch afterward: fenced finish() sees 0 changes and returns 409 without corruption.
    releaseFirst();
    const lateRes = await firstReq;
    expect(lateRes.status).toBe(409);
    expect(await lateRes.json()).toEqual({ error: "import-in-progress" });
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
    const terms = await d1
      .prepare("SELECT term FROM word_list_entries ORDER BY term")
      .all<{ term: string }>();
    expect(terms.results.map((r) => r.term)).toEqual(["lamp", "shine"]);
  });

  const interceptRun = (
    match: string,
    opts?: {
      once?: boolean;
      onBatch?: (stmts: Parameters<TestD1Database["batch"]>[0]) => Promise<unknown[]>;
    },
  ) => {
    let hit!: () => void;
    const atGate = new Promise<void>((r) => {
      hit = r;
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let armed = true;
    const db: Pick<TestD1Database, "prepare" | "batch" | "exec"> = {
      exec: (q) => d1.exec(q),
      batch: (stmts) => (opts?.onBatch ? opts.onBatch(stmts) : d1.batch(stmts)),
      prepare: (q) => {
        const real = d1.prepare(q);
        if (!armed || !q.includes(match)) return real;
        if (opts?.once) armed = false;
        return {
          bind: (...args: unknown[]) => {
            const bound = real.bind(...args);
            return {
              first: <T = Record<string, unknown>>(col?: string) => bound.first<T>(col),
              all: <T = Record<string, unknown>>() => bound.all<T>(),
              run: async () => {
                hit();
                await gate;
                return bound.run();
              },
            };
          },
        } as unknown as ReturnType<TestD1Database["prepare"]>;
      },
    };
    return { db, atGate, release };
  };

  test("stale writer paused before createList resumes after replacement claim without double lists", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T02:00:00.000Z");
    const t1 = new Date(t0.getTime() + STALE_WRITING_MS + 1000);

    // Pause both Writer A (t0) and replacement Writer B (t1) BEFORE INSERT INTO word_lists
    // so neither saw an existing list at lookup time.
    const a = interceptRun("INSERT INTO word_lists", { once: true });
    const b = interceptRun("INSERT INTO word_lists", { once: true });
    const reqA = handleWordImport(
      post({ step: "commit", text: multi, name: "race", lang: "en", mode: "bilingual" }),
      { ...deps, db: a.db, now: () => t0 },
    );
    await a.atGate;

    const reqB = handleWordImport(
      post({ step: "commit", text: multi, name: "race", lang: "en", mode: "bilingual" }),
      { ...deps, db: b.db, now: () => t1 },
    );
    await b.atGate;

    // Stale Writer A resumes first: atomic createClaimedList sees t0 != t1 and rejects with 409.
    a.release();
    const resA = await reqA;
    expect(resA.status).toBe(409);
    expect(await resA.json()).toEqual({ error: "import-in-progress" });

    b.release();
    const resB = await reqB;
    expect(resB.status).toBe(200);
    const bodyB = await resB.json();
    expect(bodyB).toMatchObject({ added: 2 });
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
    expect(
      await d1.prepare("SELECT count(*) AS n FROM word_list_entries").first<{ n: number }>(),
    ).toEqual({ n: 2 });
    expect(
      await d1
        .prepare("SELECT status, result_ref FROM import_jobs WHERE email=?")
        .bind(EMAIL)
        .first<{ status: string; result_ref: string | null }>(),
    ).toEqual({ status: "done", result_ref: bodyB.listId });
  });

  test("interleaved retry stays locked until failed list cleanup deletes half-list", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T03:00:00.000Z");

    const paused = interceptRun("DELETE FROM word_lists", {
      onBatch: async () => {
        throw new Error("sync boom");
      },
    });
    const failedReq = handleWordImport(
      post({ step: "commit", text: multi, name: "cleanup", lang: "en", mode: "bilingual" }),
      { ...deps, db: paused.db, now: () => t0 },
    );
    await paused.atGate;

    // Status stays 'writing' while list deletion is in flight: immediate retry sees 409, not a doomed list.
    const immediateDuringCleanup = await handleWordImport(
      post({ step: "commit", text: multi, name: "cleanup", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => new Date(t0.getTime() + 500) },
    );
    expect(immediateDuringCleanup.status).toBe(409);

    paused.release();
    const failedRes = await failedReq;
    expect(failedRes.status).toBe(500);
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 0 },
    );
    expect(
      await d1
        .prepare("SELECT status, result_ref FROM import_jobs WHERE email=?")
        .bind(EMAIL)
        .first<{ status: string; result_ref: string | null }>(),
    ).toEqual({ status: "failed", result_ref: null });

    // Immediate retry after cleanup completes cleanly with one intact list.
    const retryRes = await commit("bilingual", multi);
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ added: 2 });
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
  });

  test("stale failure cleanup cannot delete an adopted list; zero-row result_ref update returns 409", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T04:00:00.000Z");
    const t1 = new Date(t0.getTime() + STALE_WRITING_MS + 1000);

    // Subcase A: failing Writer A pauses right before deleteClaimedList until Writer B adopts & finishes.
    const pausedDel = interceptRun("DELETE FROM word_lists", {
      onBatch: async () => {
        throw new Error("sync boom");
      },
    });
    const reqA = handleWordImport(
      post({ step: "commit", text: multi, name: "adopt", lang: "en", mode: "bilingual" }),
      { ...deps, db: pausedDel.db, now: () => t0 },
    );
    await pausedDel.atGate;

    const reqB = await handleWordImport(
      post({ step: "commit", text: multi, name: "adopt", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => t1 },
    );
    expect(reqB.status).toBe(200);
    const adopted = await reqB.json();

    pausedDel.release();
    expect((await reqA).status).toBe(500);
    expect(await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>()).toEqual(
      { n: 1 },
    );
    expect(
      await d1.prepare("SELECT count(*) AS n FROM word_list_entries").first<{ n: number }>(),
    ).toEqual({ n: 2 });
    expect(
      await d1
        .prepare("SELECT status, result_ref FROM import_jobs WHERE email=?")
        .bind(EMAIL)
        .first<{ status: string; result_ref: string | null }>(),
    ).toEqual({ status: "done", result_ref: adopted.listId });

    // Subcase B: zero-row result_ref UPDATE aborts with 409 without reaching sync.
    await d1
      .prepare(
        "UPDATE import_jobs SET status='writing', result_ref=NULL, updated_at=? WHERE email=?",
      )
      .bind(t0.toISOString(), EMAIL)
      .run();
    let syncCalled = false;
    const pausedRef = interceptRun("SET result_ref = ?", {
      onBatch: async (stmts) => {
        syncCalled = true;
        return d1.batch(stmts);
      },
    });
    const reqLegacy = handleWordImport(
      post({ step: "commit", text: multi, name: "adopt", lang: "en", mode: "bilingual" }),
      { ...deps, db: pausedRef.db, now: () => t1 },
    );
    await pausedRef.atGate;

    // Steal claim before reqLegacy's result_ref UPDATE executes.
    const t2 = new Date(t1.getTime() + STALE_WRITING_MS + 1000);
    const stolen = await handleWordImport(
      post({ step: "commit", text: multi, name: "adopt", lang: "en", mode: "bilingual" }),
      { ...deps, now: () => t2 },
    );
    expect(stolen.status).toBe(200);

    pausedRef.release();
    const refRaceRes = await reqLegacy;
    expect(refRaceRes.status).toBe(409);
    expect(await refRaceRes.json()).toEqual({ error: "import-in-progress" });
    expect(syncCalled).toBe(false);
  });

  test("stale failure cleanup paused at child deletion after parent removal leaves recovered entries intact", async () => {
    const multi = `${text}\n2,它闪耀。,shine,闪耀,It shines.,shine`;
    const t0 = new Date("2026-12-10T05:00:00.000Z");
    const t1 = new Date(t0.getTime() + STALE_WRITING_MS + 1000);

    for (const childTable of ["word_reviews", "word_list_entries"] as const) {
      d1 = createTestD1(SCHEMA);
      deps = { user: { email: EMAIL }, owner: true, flags: {}, db: d1 };

      // Fail sync, let guarded parent word_lists deletion run, and pause right before deleting child rows.
      const pausedChild = interceptRun(`DELETE FROM ${childTable}`, {
        onBatch: async () => {
          throw new Error("sync boom");
        },
      });
      const reqA = handleWordImport(
        post({ step: "commit", text: multi, name: "child-race", lang: "en", mode: "bilingual" }),
        { ...deps, db: pausedChild.db, now: () => t0 },
      );
      await pausedChild.atGate;

      // Replacement Writer B reclaims the same reserved list id, recreates it, and writes both entries.
      const reqB = await handleWordImport(
        post({ step: "commit", text: multi, name: "child-race", lang: "en", mode: "bilingual" }),
        { ...deps, now: () => t1 },
      );
      expect(reqB.status).toBe(200);
      const recovered = await reqB.json();

      // Resuming old cleanup must delete 0 child rows and preserve the completed list + entries.
      pausedChild.release();
      expect((await reqA).status).toBe(500);
      expect(
        await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>(),
      ).toEqual({ n: 1 });
      expect(
        await d1.prepare("SELECT count(*) AS n FROM word_list_entries").first<{ n: number }>(),
      ).toEqual({ n: 2 });
      expect(
        await d1
          .prepare("SELECT status, result_ref FROM import_jobs WHERE email=?")
          .bind(EMAIL)
          .first<{ status: string; result_ref: string | null }>(),
      ).toEqual({ status: "done", result_ref: recovered.listId });

      // Ordinary deleteList still deletes parent + child entries normally.
      await new WordsD1Repo(d1, EMAIL).deleteList(recovered.listId);
      expect(
        await d1.prepare("SELECT count(*) AS n FROM word_lists").first<{ n: number }>(),
      ).toEqual({ n: 0 });
      expect(
        await d1.prepare("SELECT count(*) AS n FROM word_list_entries").first<{ n: number }>(),
      ).toEqual({ n: 0 });
    }
  });
});
