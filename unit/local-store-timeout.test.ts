import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { LOCAL_DB_TIMEOUT_MS, LocalStoreTimeout, withTimeout } from "@/app/lib/localStore";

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
    expect(store).toMatch(/blocking\(\)/);
  });
});
