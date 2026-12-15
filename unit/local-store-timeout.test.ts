import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import {
  GM_COUNT_KEY,
  LOCAL_DB_TIMEOUT_MS,
  LocalStoreTimeout,
  deleteLocalCards,
  idbLoader,
  readLocalStore,
  readUserscriptStatus,
  wipeLocalStore,
  withTimeout,
} from "@/app/lib/localStore";
import { stubGlobals } from "./support/globals";

/**
 * Why /list could load forever.
 *
 * `openDB` does not reject when it cannot proceed: if another connection holds
 * `lianki-keyval` open while this open needs an upgrade, the browser fires
 * `blocked` and the promise never settles. The userscript keeps that database
 * open on lianki.com, so a second tab was enough. With no deadline and no
 * `blocked` handler, the page sat on "Loading local cards..." with nothing in
 * the console and nothing on the network to look at.
 */
describe("withTimeout", () => {
  test("passes a value through untouched", async () => {
    expect(await withTimeout(Promise.resolve(42), "x", 1000)).toBe(42);
  });

  test("passes a rejection through unchanged, rather than masking it", async () => {
    const boom = new Error("real failure");
    await expect(withTimeout(Promise.reject(boom), "x", 1000)).rejects.toThrow("real failure");
  });

  test("rejects a promise that never settles — the actual bug", async () => {
    const never = new Promise<number>(() => {});
    await expect(withTimeout(never, "opening the local database", 20)).rejects.toThrow(
      LocalStoreTimeout,
    );
  });

  test("the message says what to do about it", async () => {
    // "Failed to load local cards, install the userscript" was the old message
    // and it was misleading: the userscript was installed, and was in fact the
    // thing holding the database open.
    const never = new Promise<number>(() => {});
    await expect(withTimeout(never, "opening the local database", 20)).rejects.toThrow(
      /close other Lianki tabs/i,
    );
  });

  test("does not fire once the work has settled", async () => {
    // A late timer must not reject an already-resolved read, which would
    // surface a phantom error after the cards had rendered.
    let rejected = false;
    const p = withTimeout(Promise.resolve("ok"), "x", 10).catch(() => {
      rejected = true;
    });
    await p;
    await new Promise((r) => setTimeout(r, 40));
    expect(rejected).toBe(false);
  });

  test("the default deadline is long enough for a real read, short enough to notice", () => {
    expect(LOCAL_DB_TIMEOUT_MS).toBeGreaterThanOrEqual(3_000);
    expect(LOCAL_DB_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });
});

describe("the readers agree on one schema", () => {
  const guest = readFileSync(
    join(process.cwd(), "app/(app)/list/components/GuestListClient.tsx"),
    "utf-8",
  );
  const store = readFileSync(join(process.cwd(), "app/lib/localStore.ts"), "utf-8");

  test("the guest list does not open the database itself any more", () => {
    // localStore.ts says every reader of the `card:` layout goes through it;
    // this component had its own copy, which is how it missed the timeout.
    expect(guest).not.toMatch(/openDB\(/);
    expect(guest).toMatch(/readLocalStore\(/);
  });

  test("cards are read as one range, not one request per card", () => {
    // ~2000 awaited get() calls in a single readonly transaction is both slow
    // and liable to outlive its own transaction.
    expect(store).toMatch(/getAll\(cardKeyRange\(\)\)/);
    // Scoped to readLocalStore: wipeLocalStore still iterates keys, which is
    // correct for a readwrite delete.
    const read = store.slice(
      store.indexOf("export async function readLocalStore"),
      store.indexOf("export async function deleteLocalCards"),
    );
    expect(read).not.toMatch(/for \(const key of/);
  });

  test("the open declares blocked handlers, so the stall is at least visible", () => {
    expect(store).toMatch(/blocked\(\)/);
    expect(store).toMatch(/blocking\(/);
  });
});

/**
 * The module against a fake `idb` (review of #1192): a connection that opens
 * after the deadline must be closed, or it blocks the next upgrade for as long
 * as the page lives; and a connection asked to make way for an upgrade closes.
 */
describe("the local store against a fake IndexedDB", () => {
  type Store = Map<string, unknown>;
  const realLoad = idbLoader.load;
  let restoreGlobals: () => void = () => {};

  function fakeDb(data: Store) {
    const db = {
      closed: 0,
      close() {
        db.closed++;
      },
      transaction() {
        const store = {
          getAll: async (range: { lower: string; upper: string }) =>
            [...data.entries()]
              .filter(([k]) => k >= range.lower && k <= range.upper)
              .map(([, v]) => v),
          get: async (k: string) => data.get(k),
          getAllKeys: async () => [...data.keys()],
          delete: async (k: string) => void data.delete(k),
        };
        return { objectStore: () => store, done: Promise.resolve() };
      },
    };
    return db;
  }

  /** openDB that resolves when `release()` is called, and records the hooks it got. */
  function install(open: (hooks: Record<string, (...a: unknown[]) => void>) => Promise<unknown>) {
    idbLoader.load = (async () => ({
      openDB: (_n: string, _v: number, hooks: Record<string, (...a: unknown[]) => void>) =>
        open(hooks),
    })) as unknown as typeof idbLoader.load;
  }

  beforeEach(() => {
    restoreGlobals = stubGlobals({
      IDBKeyRange: { bound: (lower: string, upper: string) => ({ lower, upper }) },
    });
  });
  afterEach(() => {
    idbLoader.load = realLoad;
    restoreGlobals();
  });

  const card = (url: string, due: string) => ({ url, card: { due } });

  test("reads cards due-first with the GM count, and closes the connection", async () => {
    const db = fakeDb(
      new Map<string, unknown>([
        ["card:b", card("b", "2026-02-01")],
        ["card:a", card("a", "2026-01-01")],
        ["card:x", { url: "x" }], // no card: skipped
        [GM_COUNT_KEY, 3],
        ["other", 1],
      ]),
    );
    install(async () => db);
    const snap = await readLocalStore();
    expect(snap.cards.map((c) => c.url)).toEqual(["a", "b"]);
    expect(snap.gmCount).toBe(3);
    expect(db.closed).toBe(1);
  });

  test("a missing GM count reads as null", async () => {
    install(async () => fakeDb(new Map()));
    expect((await readLocalStore()).gmCount).toBeNull();
  });

  test("deletes only the urls it holds; wipes cards and the count, nothing else", async () => {
    const data = new Map<string, unknown>([
      ["card:a", card("a", "2026-01-01")],
      ["card:b", card("b", "2026-01-01")],
      [GM_COUNT_KEY, 2],
      ["other", 1],
      [5 as unknown as string, 1], // a non-string key is left alone
    ]);
    install(async () => fakeDb(data));
    expect(await deleteLocalCards([])).toBe(0);
    expect(await deleteLocalCards(["a", "zzz"])).toBe(1);
    expect(data.has("card:a")).toBe(false);
    expect(await wipeLocalStore()).toBe(1);
    expect([...data.keys()]).toEqual(["other", 5 as unknown as string]);
  });

  test("an open that succeeds after the deadline is closed, not leaked", async () => {
    const db = fakeDb(new Map());
    let release!: () => void;
    install(() => new Promise((r) => (release = () => r(db))));
    const restoreTimer = stubGlobals({
      setTimeout: (fn: () => void) => (fn(), 0) as unknown as ReturnType<typeof setTimeout>,
    });
    let error: unknown;
    try {
      await readLocalStore().catch((e) => (error = e));
    } finally {
      restoreTimer();
    }
    expect(error).toBeInstanceOf(LocalStoreTimeout);
    expect(db.closed).toBe(0);
    release(); // the blocker went away: the pending open now succeeds…
    await new Promise((r) => setTimeout(r, 0));
    expect(db.closed).toBe(1); // …and that connection is closed at once
  });

  test("blocked warns; blocking closes this connection so the upgrade can proceed", async () => {
    let hooks: Record<string, (...a: unknown[]) => void> = {};
    const db = fakeDb(new Map());
    install(async (h) => {
      hooks = h;
      return db;
    });
    await readLocalStore();
    const warn = console.warn;
    console.warn = () => {};
    try {
      hooks.blocked!();
      const target = { close: () => db.close() };
      hooks.blocking!(1, 2, { target });
      const created: string[] = [];
      hooks.upgrade!({
        objectStoreNames: { contains: () => false },
        createObjectStore: (n: string) => created.push(n),
      });
      hooks.upgrade!({ objectStoreNames: { contains: () => true }, createObjectStore: () => {} });
      expect(created).toEqual(["keyval"]);
    } finally {
      console.warn = warn;
    }
    expect(db.closed).toBe(2); // once after the read, once for the upgrade
  });

  test("the userscript's status: parsed, absent, or unreadable", () => {
    const store = new Map<string, string>();
    const restore = stubGlobals({
      localStorage: { getItem: (k: string) => store.get(k) ?? null },
    });
    try {
      expect(readUserscriptStatus()).toBeNull();
      store.set("lk:status", '{"version":"2.24.35","cardCount":1,"dueCount":0,"lastSync":1}');
      expect(readUserscriptStatus()?.version).toBe("2.24.35");
      store.set("lk:status", "{not json");
      expect(readUserscriptStatus()).toBeNull();
    } finally {
      restore();
    }
  });
});
