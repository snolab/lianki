"use client";

/**
 * The "Local" store: the `lianki-keyval` IndexedDB database on lianki.com.
 *
 * This is a mirror the userscript writes in `syncToSiteDB()` — cards live under
 * `card:<url>` keys and the GM-storage card count under `meta:gm-count`. It is
 * the only one of the three stores the page itself can read: "Script" is
 * Tampermonkey `GM_setValue` (not page-accessible; it only leaves a summary in
 * `localStorage["lk:status"]`) and "Cloud" is server-side.
 *
 * Every reader of that schema goes through this module so the key layout is
 * described in exactly one place.
 */

export const LOCAL_DB_NAME = "lianki-keyval";
export const LOCAL_STORE_NAME = "keyval";
export const CARD_KEY_PREFIX = "card:";
export const GM_COUNT_KEY = "meta:gm-count";
export const USERSCRIPT_STATUS_KEY = "lk:status";

/** A card as the userscript mirrors it into IndexedDB. */
export type LocalCard = {
  url: string;
  title?: string;
  card: {
    due: string | Date;
    stability: number;
    difficulty: number;
    elapsed_days: number;
    scheduled_days: number;
    reps: number;
    lapses: number;
    state: number;
    last_review?: string | Date;
  };
  log?: Record<string, unknown>[];
  hlc?: { timestamp: number; counter: number; deviceId: string };
  /** false when the userscript still has the card queued for the server. */
  synced?: boolean;
};

/** The summary the userscript drops in localStorage for the Script store. */
export type UserscriptStatus = {
  version: string;
  cardCount: number;
  dueCount: number;
  lastSync: number;
};

/**
 * How long to wait for IndexedDB before giving up.
 *
 * `openDB` can hang **forever** with no error: when another connection holds
 * the database open and this open needs an upgrade, the browser fires
 * `blocked` and the promise simply never settles. The userscript keeps
 * `lianki-keyval` open on lianki.com, and a second tab is enough to trigger
 * it — which is exactly how /list came to sit on "Loading local cards..."
 * indefinitely. A visible failure is far better than a spinner with no end.
 */
export const LOCAL_DB_TIMEOUT_MS = 8_000;

export class LocalStoreTimeout extends Error {
  constructor(what: string) {
    super(
      `${what} timed out after ${LOCAL_DB_TIMEOUT_MS}ms. Another tab or the userscript may be holding the local database open — close other Lianki tabs and reload.`,
    );
    this.name = "LocalStoreTimeout";
  }
}

/**
 * Reject rather than hang, so a caller can show something.
 *
 * `onLate` gets a value that arrives after the deadline: nobody awaits it any
 * more, so a resource in it (an open database connection) must be released
 * there, or it outlives the page's interest in it and blocks the next upgrade.
 */
export function withTimeout<T>(
  work: Promise<T>,
  what: string,
  ms = LOCAL_DB_TIMEOUT_MS,
  onLate?: (late: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new LocalStoreTimeout(what));
    }, ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        if (timedOut) onLate?.(v);
        else resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Key range covering every `card:` entry.
 *
 * Reading the cards as one ranged `getAll` replaces a loop of ~2000 awaited
 * `get()` calls inside a single readonly transaction. That loop was both slow
 * and fragile: an IndexedDB transaction auto-commits once the event loop
 * yields with no pending request, so a long enough loop can find its own
 * transaction already finished.
 */
export function cardKeyRange(): IDBKeyRange {
  return IDBKeyRange.bound(CARD_KEY_PREFIX, `${CARD_KEY_PREFIX}\uffff`);
}

/** How `idb` is loaded: a seam so tests can hand in a fake IndexedDB. */
export const idbLoader = { load: () => import("idb") };

async function openLocalDB() {
  const { openDB } = await idbLoader.load();
  return withTimeout(
    openDB(LOCAL_DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(LOCAL_STORE_NAME)) db.createObjectStore(LOCAL_STORE_NAME);
      },
      blocked() {
        // Another connection is pending an upgrade. Without this the open just
        // never resolves; the timeout above turns it into an error.
        console.warn("[Lianki] local database open is blocked by another connection");
      },
      blocking(_current, _blocked, event) {
        // Our reads are short; yield at once rather than hold up the
        // userscript's (or another tab's) upgrade.
        console.warn("[Lianki] closing the local database: another connection wants to upgrade it");
        (event.target as IDBDatabase).close();
      },
    }),
    "opening the local database",
    LOCAL_DB_TIMEOUT_MS,
    // The open went through after we gave up on it: close it, or this page
    // keeps a connection nobody uses and blocks the next upgrade.
    (late) => late.close(),
  );
}

export type LocalSnapshot = {
  cards: LocalCard[];
  /** Card count the userscript last reported for its own GM store. */
  gmCount: number | null;
};

/** Read every mirrored card plus the GM-store count, due-date ascending. */
export async function readLocalStore(): Promise<LocalSnapshot> {
  const db = await openLocalDB();
  try {
    const tx = db.transaction(LOCAL_STORE_NAME, "readonly");
    const store = tx.objectStore(LOCAL_STORE_NAME);
    // One ranged read for every card, plus the count — two requests instead of
    // one per card. See cardKeyRange for why the per-key loop had to go.
    const [values, gm] = await withTimeout(
      Promise.all([store.getAll(cardKeyRange()), store.get(GM_COUNT_KEY)]),
      "reading the local database",
    );
    const cards: LocalCard[] = (values as LocalCard[]).filter((v) => v?.card);
    await tx.done;
    cards.sort((a, b) => +new Date(a.card.due) - +new Date(b.card.due));
    return { cards, gmCount: typeof gm === "number" ? gm : null };
  } finally {
    db.close();
  }
}

/** Delete the given urls from the mirror. Returns how many keys went away. */
export async function deleteLocalCards(urls: string[]): Promise<number> {
  if (!urls.length) return 0;
  const db = await openLocalDB();
  try {
    const tx = db.transaction(LOCAL_STORE_NAME, "readwrite");
    const store = tx.objectStore(LOCAL_STORE_NAME);
    let deleted = 0;
    for (const url of urls) {
      const key = CARD_KEY_PREFIX + url;
      if ((await store.get(key)) !== undefined) {
        await store.delete(key);
        deleted++;
      }
    }
    await tx.done;
    return deleted;
  } finally {
    db.close();
  }
}

/**
 * Drop every mirrored card and the GM count.
 *
 * This only clears the *mirror*: the userscript's own GM storage is untouched
 * and will repopulate it on its next visit to lianki.com. Say so in the UI.
 */
export async function wipeLocalStore(): Promise<number> {
  const db = await openLocalDB();
  try {
    const tx = db.transaction(LOCAL_STORE_NAME, "readwrite");
    const store = tx.objectStore(LOCAL_STORE_NAME);
    const keys = await store.getAllKeys();
    let deleted = 0;
    for (const key of keys) {
      if (typeof key !== "string") continue;
      if (key.startsWith(CARD_KEY_PREFIX)) deleted++;
      else if (key !== GM_COUNT_KEY) continue;
      await store.delete(key);
    }
    await tx.done;
    return deleted;
  } finally {
    db.close();
  }
}

/** The Script store's self-report, or null when the userscript never ran here. */
export function readUserscriptStatus(): UserscriptStatus | null {
  try {
    const raw = localStorage.getItem(USERSCRIPT_STATUS_KEY);
    return raw ? (JSON.parse(raw) as UserscriptStatus) : null;
  } catch {
    return null;
  }
}
