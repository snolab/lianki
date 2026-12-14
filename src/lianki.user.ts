// ==UserScript==
// @name        Lianki
// @name:en     Lianki LiCards
// @name:zh     链卡 Lianki
// @name:zh-CN  链卡 Lianki
// @namespace   Violentmonkey Scripts
// @match       *://*/*
// @grant       GM_xmlhttpRequest
// @grant       GM_setValue
// @grant       GM_getValue
// @grant       GM_addValueChangeListener
// @grant       GM_removeValueChangeListener
// @grant       GM_deleteValue
// @grant       GM_info
// @grant       unsafeWindow
// @grant       GM_registerMenuCommand
// @version     2.24.90
// @author      lianki.com
// @description LiCards by Lianki: turn any web page into a spaced-repetition card and review it right on the page (Alt+F). Offline-first with IndexedDB sync. Press , or . (or media keys) to control video speed with difficulty markers.
// @description:zh    链卡（Lianki）：把任意网页变成间隔重复卡片，直接在网页上复习（Alt+F）。离线优先，IndexedDB 同步。按 , 或 .（或媒体键）调节视频速度，并标记难度。
// @description:zh-CN 链卡（Lianki）：把任意网页变成间隔重复卡片，直接在网页上复习（Alt+F）。离线优先，IndexedDB 同步。按 , 或 .（或媒体键）调节视频速度，并标记难度。
// @run-at      document-end
// @downloadURL https://lianki.com/lianki.user.js
// @updateURL   https://lianki.com/lianki.meta.js
// @connect     lianki.com
// @connect     www.lianki.com
// ==/UserScript==

// The feature is named LiCards (zh: 链卡) — docs/i18n.md, "Product names". The
// bare @name stays "Lianki": a script manager identifies an installed script by
// @name + @namespace, so renaming it would make a fresh install from lianki.com
// a second copy beside the old one. The localized @name:* lines change only
// what the manager displays.

import { fsrs, generatorParameters, Rating } from "ts-fsrs";
// Watch-time accounting is a grow-only CRDT whose merge rules the server relies
// on byte-for-byte, so it is imported from the shared core rather than inlined
// the way normalizeUrl/HLC are — a drift here would silently mis-count hours.
// Deep import, not the barrel: pulling in @lianki/core's index would also drag
// its normalizeUrl into the bundle, and the bundler would rename the userscript's
// own inlined copy out from under unit/normalizeUrl-userscript-drift.test.ts.
import {
  coverageBuckets,
  decodeCoverage,
  emptyWatchStats,
  encodeCoverage,
  localDayKey,
  markCoverage,
  mergeWatchStats,
  newCoverage,
  sanitizeWatchStats,
  COV_BUCKET_S,
} from "@lianki/core/watchStats";
import {
  describeFocus,
  makeFocus,
  parseFocus,
  serializeFocus,
  focusMatches,
  FOCUS_INBOX_KEY,
  parseFocusInbox,
} from "@lianki/core/reviewFocus";
import { heatmapBuckets, rateColor, videoDifficulty } from "@lianki/core/difficulty";
import { dueWindow, isProvablyDeleted } from "@lianki/core/duePrune";
import { activeTitleRules, cleanTitle } from "@lianki/core/titleClean";
import { startGdocStream } from "./gdoc-stream";
import { USERSCRIPT_CONTROL_ATTRIBUTE, publishUserscriptVersion } from "../lib/userscript-install";
import { startPortableLi } from "./portable-li";
import { pageChatHttpClient } from "./page-chat-http-client";
import { pageChatFetch } from "./page-chat-fetch";
import { portableUiBundled } from "./portable-ui-loader";
import portableWindow, { portableChatStrings } from "./portable-window";
import { mirrorPartnerSwitch, startPartner } from "./partner";
import { pillChat, watchPillChatFlag } from "./pill-chat";
import { fillUs, friendlyError, userscriptStrings } from "./userscript-strings";

/** The userscript's own strings in the browser's language (userscript-strings.ts). */
const US = userscriptStrings();
import {
  REVIEW_FILTERS_EVENT,
  REVIEW_FILTERS_KEY,
  deviceFilters,
  mirrorReviewFilters,
} from "../lib/review-filters";

declare const GM_xmlhttpRequest: Function;
declare const GM_addValueChangeListener:
  | undefined
  | ((key: string, fn: (...args: unknown[]) => void) => number);
declare const GM_removeValueChangeListener: undefined | ((id: number) => void);
const portableWatch = (key: string, changed: () => void) => {
  if (
    typeof GM_addValueChangeListener !== "function" ||
    typeof GM_removeValueChangeListener !== "function"
  )
    return () => {};
  const id = GM_addValueChangeListener(key, changed);
  return () => GM_removeValueChangeListener?.(id);
};
declare const GM_setValue: (key: string, value: any) => void;
declare const GM_getValue: (key: string, defaultValue?: any) => any;
declare const GM_deleteValue: (key: string) => void;
declare const GM_info: { script: { version: string } };
/** Missing on a manager that does not grant it: the sites list is then reached from the prompt only. */
declare const GM_registerMenuCommand: ((name: string, fn: () => void) => unknown) | undefined;
/** Set by the dev loader's server only: where it serves the partner's script. */
declare const __LK_PARTNER_SRC__: string | undefined;

if (window.self === window.top) {
  globalThis.unload_Lianki?.();
  globalThis.unload_Lianki = main();
} else {
  installFrameKeyRelay();
}

/**
 * The hotkey, when the page you are reading lives in an iframe.
 *
 * Keyboard events are delivered to the focused document and never cross a
 * document boundary. A reader that renders its content into a frame therefore
 * swallows every key Lianki listens for. Measured on books.snomiao.dev, whose
 * calibre-web reader uses `<iframe srcdoc sandbox="allow-scripts …">`: with
 * focus in the reader, the top document received ZERO keydowns.
 *
 * That frame cannot host Lianki itself. Its `sandbox` omits `allow-same-origin`,
 * so its origin is opaque: no storage, and every request to lianki.com is
 * cross-origin. What it can do is notice the hotkey and tell its parent.
 *
 * Relayed one hop at a time rather than straight to `window.top`, so each level
 * can check the sender is genuinely one of its own child frames. A message from
 * an unrelated page then cannot pop the dialog open.
 */
const KEY_RELAY = "lianki:hotkey";

function isHotkey(e) {
  return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyF";
}

/** Is this WindowProxy one of our own direct child frames? */
function isChildFrame(source) {
  for (let i = 0; i < window.frames.length; i++) {
    if (window.frames[i] === source) return true;
  }
  return false;
}

function relayPayload(e) {
  return {
    type: KEY_RELAY,
    code: e.code,
    altKey: e.altKey,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    shiftKey: e.shiftKey,
  };
}

function installFrameKeyRelay() {
  document.addEventListener(
    "keydown",
    (e) => {
      // Forward every key, not just the one that opens the dialog: once it IS
      // open, the ratings are pressed with the focus still in here.
      window.parent.postMessage(relayPayload(e), "*");
    },
    true,
  );
  // A frame between the reader and the top passes its children's relays on.
  window.addEventListener("message", (e) => {
    if (e.data?.type === KEY_RELAY && isChildFrame(e.source)) {
      window.parent.postMessage(e.data, "*");
    }
  });
}

/**
 * The relay, for a frame the manager will not inject into.
 *
 * A userscript manager matches on url, and a `srcdoc` frame has none — plus
 * `sandbox` without `allow-same-origin` gives it an opaque origin. Measured on
 * calibre-web's reader: a probe frame ran its own script and fired a key on its
 * own document, and no injected listener answered. Nothing of ours is in there.
 *
 * But the parent owns the `srcdoc` attribute, so the relay can be written into
 * the frame's own markup. It runs under `allow-scripts`, which the reader
 * already grants, and needs nothing else — in particular the sandbox is left
 * exactly as the site set it. Widening it to `allow-same-origin` would also
 * work and was tried; it hands page scripts the parent's origin, which is not
 * ours to give away.
 */
const SRCDOC_RELAY_FLAG = "liankiRelay";

/**
 * Proof that a relayed key came from a frame we wrote into.
 *
 * The obvious check — is `event.source` one of `window.frames` — cannot be
 * trusted here. A userscript manager runs us in its own world, where the
 * WindowProxy handed to a message listener need not be the same object as the
 * one in our `window.frames`, so the identity test silently failed and every
 * relayed key was dropped. Measured: the frame posted `KeyF+alt`, the parent
 * received it, and the dialog stayed shut.
 *
 * A nonce is immune to that: only a frame whose markup we wrote can quote it.
 * A page could read it out of its own `srcdoc` and forge one, which buys an
 * attacker the ability to open a review dialog — not worth defending against.
 */
const RELAY_NONCE = Math.random().toString(36).slice(2) + Date.now().toString(36);

function srcdocRelaySource(frameId) {
  const head = 'type:"' + KEY_RELAY + '",nonce:"' + RELAY_NONCE + '",frameId:"' + frameId + '"';
  // Split the closing tag so this file never contains one inside a string.
  return (
    "<script>(function(){try{if(window.__liankiRelay)return;window.__liankiRelay=1;" +
    "parent.postMessage({" +
    head +
    ',code:"__alive"},"*");' +
    'document.addEventListener("keydown",function(e){try{parent.postMessage({' +
    head +
    ",code:e.code,altKey:e.altKey,ctrlKey:e.ctrlKey,metaKey:e.metaKey,shiftKey:e.shiftKey" +
    '},"*")}catch(_){}},true)}catch(_){}})()<' +
    "/script>"
  );
}

/** Frames that have reported their relay running, by the id we gave them. */
const liveRelays = new Set();
let frameSeq = 0;

function installSrcdocRelays() {
  // The extension already runs a content script in every frame, including the
  // sandboxed ones a userscript manager will not touch. Rewriting srcdoc there
  // would be pure cost: it reloads the frame, and a reader's srcdoc can be the
  // whole book.
  if (document.documentElement.dataset.liankiExt) return () => {};

  /**
   * Re-injection is capped, hard.
   *
   * Writing srcdoc reloads the frame, and a reader's srcdoc can be the entire
   * book — three megabytes. A retry loop against that is not a retry loop, it
   * is a denial of service against the page you are reading: measured, a
   * three-second sweep re-parsed the book until the tab stopped responding.
   * Two attempts, then leave the page alone.
   */
  const MAX_INJECTS = 2;
  /** Above this, rewriting srcdoc costs more than the hotkey is worth. */
  const MAX_SRCDOC = 512 * 1024;
  const attempts = new WeakMap();

  const inject = (f) => {
    const src = f.getAttribute("srcdoc") || "";
    // Skip the tracking-pixel sized frames the web is full of; a document a
    // person reads in is not 40 bytes of markup.
    if (src.length < 200) return;
    // And skip the enormous ones. Writing srcdoc reloads the frame, so the cost
    // of injecting is the cost of re-parsing whatever is in there. calibre-web
    // puts an entire book in one srcdoc — measured at 3.7 MB — and rewriting it
    // during page load made the reader take longer than half a minute to become
    // usable. A hotkey is not worth that; such a frame is left alone.
    if (src.length > MAX_SRCDOC) return;
    const n = attempts.get(f) ?? 0;
    if (n >= MAX_INJECTS) return;
    attempts.set(f, n + 1);
    const id = `${RELAY_NONCE}-${++frameSeq}`;
    f.dataset[SRCDOC_RELAY_FLAG] = id;
    try {
      f.setAttribute("srcdoc", srcdocRelaySource(id) + stripRelay(src));
    } catch {}
  };

  const sweep = () => {
    for (const f of document.querySelectorAll("iframe[srcdoc]")) {
      const id = f.dataset[SRCDOC_RELAY_FLAG];
      // Never injected, or the page replaced srcdoc and threw our script away.
      if (!id || !(f.getAttribute("srcdoc") || "").includes(id)) {
        inject(f);
        continue;
      }
      if (liveRelays.has(id)) continue;
      // Injected, attribute still carries it, and yet the frame never reported
      // in: the write landed on the attribute without the document reloading.
      // Seen on a reader whose srcdoc is the whole book. One more try, then the
      // cap stops us.
      inject(f);
    }
  };

  window.addEventListener("message", (e) => {
    if (e.data?.type === KEY_RELAY && e.data.nonce === RELAY_NONCE && e.data.code === "__alive") {
      liveRelays.add(e.data.frameId);
    }
  });

  sweep();
  const observer = new MutationObserver(sweep);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributeFilter: ["srcdoc"],
  });
  // One late sweep: a frame can finish loading without a mutation of ours to
  // trigger it. Not a timer — see the cap above for why a loop here is unsafe.
  const timer = setTimeout(sweep, 4000);
  return () => {
    observer.disconnect();
    clearTimeout(timer);
  };
}

/** Drop a previous relay from srcdoc, so re-injection cannot stack copies. */
function stripRelay(src) {
  const end = src.indexOf("</" + "script>");
  return src.startsWith("<script>(function(){try{if(window.__liankiRelay)") && end !== -1
    ? src.slice(end + 9)
    : src;
}

/**
 * Offline-First Core for Lianki Userscript
 *
 * This file contains:
 * - Hybrid Logical Clock (HLC) implementation
 * - GM_setValue storage layer (LDF eviction, 2000 card cap)
 * - Local FSRS calculations
 * - Background sync mechanism
 */

// ============================================================================
// Hybrid Logical Clock (HLC) - CRDT Conflict Resolution
// ============================================================================

/**
 * @typedef {Object} HLC
 * @property {number} timestamp - Physical clock (Date.now())
 * @property {number} counter - Logical counter for same timestamp
 * @property {string} deviceId - Device/session identifier
 */

/**
 * Compare two HLC timestamps
 * Returns: < 0 if a < b, 0 if equal, > 0 if a > b
 */
function compareHLC(a, b) {
  if (!a) return -1;
  if (!b) return 1;
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.deviceId.localeCompare(b.deviceId);
}

/**
 * Generate new HLC timestamp
 */
function newHLC(deviceId, lastHLC = null) {
  const now = Date.now();

  if (!lastHLC || now > lastHLC.timestamp) {
    return { timestamp: now, counter: 0, deviceId };
  }

  // Same timestamp - increment counter
  return {
    timestamp: lastHLC.timestamp,
    counter: lastHLC.counter + 1,
    deviceId,
  };
}

/**
 * Generate device ID (persisted in GM_setValue)
 */
function getOrCreateDeviceId() {
  let deviceId = GM_getValue("lk:deviceId", "");

  if (!deviceId) {
    // Generate UUID v4
    deviceId = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
    GM_setValue("lk:deviceId", deviceId);
  }

  return deviceId;
}

// ============================================================================
// GM_setValue Storage Layer
// ============================================================================

// ── GM_setValue Storage Layer ────────────────────────────────────────────────

const CARD_PREFIX = "lk:c:";
const INDEX_KEY = "lk:card-index";

function hashUrl(url) {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = (((h << 5) + h) ^ url.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/**
 * Is a failed sync worth trying again?
 *
 * Most 4xx say the request itself is wrong and will stay wrong however many
 * times it is repeated — 409 means the server already has a newer version, 404
 * means the note is gone. Those must be dropped, or they jam the queue behind
 * them forever.
 *
 * The exceptions are the ones where the SAME request can succeed later:
 *
 *   401/403 — not signed in yet. A guest reviews cards before ever having an
 *             account; those reviews sit in the queue until they sign in. The
 *             first version of this dropped them, which silently destroyed the
 *             work of every signed-out user. The guest suite caught it.
 *   408/429 — timeout and rate limit, which literally mean "try again".
 *
 * No status at all is a network failure, and equally worth retrying.
 */
function isPermanentSyncFailure(status) {
  if (status === 401 || status === 403 || status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

/**
 * The origin of a url — scheme, host, port — or null when it will not parse.
 * Same-origin cards are served first; see GMCardStorage.getDueCards. Mirror of
 * originOf in lib/next-card.ts.
 */
function originOf(url) {
  try {
    const o = new URL(url).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

class GMCardStorage {
  _index() {
    return JSON.parse(GM_getValue(INDEX_KEY, "[]"));
  }
  _saveIndex(idx) {
    GM_setValue(INDEX_KEY, JSON.stringify(idx));
  }

  getCard(url) {
    const raw = GM_getValue(CARD_PREFIX + hashUrl(url), "");
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (c._url !== url) return null; // hash collision guard
    return c.deletedAt ? null : c;
  }

  /**
   * No card cap, and no eviction.
   *
   * This used to hold 2000 cards and, when full, delete the furthest-due one to
   * make room. That traded a bounded store for silent data loss: the evicted
   * card could be `dirty`, taking un-synced reviews with it, and the user was
   * never told. It was only ever survivable because the server held a full
   * copy — which stops being true the moment cloud sync is optional.
   *
   * The bound it bought was not worth much either: measured against real data,
   * a card is roughly 1.3 KB, so the cap guarded about 2.6 MB in an extension
   * store that handles far more.
   *
   * If a write genuinely fails (quota), the failure is surfaced and the index
   * is left untouched, so the store stays consistent and the card simply is not
   * cached locally — it still reaches the server through the sync queue. A
   * loud, recoverable failure on the NEW card beats silently deleting an old
   * one the user never chose to lose.
   */
  setCard(url, note, hlc, dirty = false) {
    const hash = hashUrl(url);
    const key = CARD_PREFIX + hash;
    const idx = this._index();
    const pos = idx.findIndex((e) => e.url === url);
    const entry = { url, due: note.card.due, hash }; // no `del`: writing a card undeletes it

    try {
      GM_setValue(key, JSON.stringify({ _url: url, note, hlc, dirty }));
    } catch (err) {
      // Prefixed so the dev loader's error sink forwards it (see
      // docs/dev-userscript-loader.md); otherwise it dies in a console nobody
      // is reading.
      console.error("[Lianki] could not store card locally:", url, err);
      return false;
    }

    if (pos >= 0) idx[pos] = entry;
    else idx.push(entry);
    this._saveIndex(idx);
    return true;
  }

  /**
   * Soft delete. Writes a tombstone instead of dropping the record.
   *
   * A hard delete flip-flops: the next prefetch sees no local copy, treats the
   * server's card as new, and puts it straight back — so deleting the same card
   * five times leaves it exactly where it was. The tombstone carries a fresh
   * HLC, so the merge in prefetchDueCards sees a LOCAL state that is NEWER than
   * the server's card and leaves it alone until the deletion reaches the server.
   *
   * Merge rules and the 90-day retention: docs/sync-merge-rules.md.
   */
  deleteCard(url) {
    const hash = hashUrl(url);
    const prev = this.getEntry(url);
    const idx = this._index();
    const pos = idx.findIndex((e) => e.url === url);
    const entry = { url, due: new Date(0).toISOString(), hash, del: 1 };
    if (pos >= 0) idx[pos] = entry;
    else idx.push(entry);
    this._saveIndex(idx);
    GM_setValue(
      CARD_PREFIX + hash,
      JSON.stringify({
        _url: url,
        note: null,
        hlc: newHLC(getOrCreateDeviceId(), prev?.hlc ?? null),
        dirty: true,
        deletedAt: Date.now(),
      }),
    );
  }

  /**
   * Undo a local delete.
   *
   * The row is still there — that is what soft deletion buys — so restoring is
   * just dropping the tombstone. The card body is gone (deleteCard nulls it),
   * so the entry becomes due now and the next add refetches the real card from
   * the server. Carries a fresh HLC so the restore outranks the tombstone it
   * replaces, on every device.
   */
  restoreCard(url) {
    const hash = hashUrl(url);
    const prev = this.getEntry(url);
    if (!prev?.del) return false;
    const idx = this._index();
    const pos = idx.findIndex((e) => e.url === url);
    const entry = { url, due: new Date().toISOString(), hash };
    if (pos >= 0) idx[pos] = entry;
    else idx.push(entry);
    this._saveIndex(idx);
    // Drop the tombstone record outright rather than rewriting it: a restored
    // url must look untouched, so the normal add path can repopulate it.
    GM_deleteValue(CARD_PREFIX + hash);
    return true;
  }

  deleteAllCards() {
    const idx = this._index();
    let n = 0;
    for (const e of idx) {
      if (e.del) continue;
      this.deleteCard(e.url);
      n++;
    }
    return n;
  }

  /** The raw record, tombstones included — merge decisions need to see them. */
  getEntry(url) {
    const raw = GM_getValue(CARD_PREFIX + hashUrl(url), "");
    if (!raw) return null;
    const c = JSON.parse(raw);
    return c._url === url ? c : null;
  }

  /**
   * Whether this url is tombstoned locally.
   *
   * Checks `del`, the flag `deleteCard` actually writes on the index entry.
   * It used to read `deletedAt`, which only ever existed on the card record —
   * so this answered "not deleted" for every tombstone, and it was called from
   * nowhere, which together let `addNote` revive deleted cards on dialog-open.
   */
  isDeleted(url) {
    const e = this.getEntry(url);
    return !!(e && (e.del || e.deletedAt));
  }

  /**
   * Drop tombstones past the retention window. Until then they must stay: a
   * tombstone is the only thing that can outvote a stale server copy.
   */
  purgeExpiredTombstones(maxAgeMs = 90 * 86400_000) {
    const now = Date.now();
    const idx = this._index();
    const keep = [];
    let removed = 0;
    for (const e of idx) {
      if (e.del) {
        const rec = this.getEntry(e.url);
        if (!rec || now - (rec.deletedAt ?? 0) > maxAgeMs) {
          GM_deleteValue(CARD_PREFIX + e.hash);
          removed++;
          continue;
        }
      }
      keep.push(e);
    }
    if (removed) this._saveIndex(keep);
    return removed;
  }

  getAllCards() {
    return this._index()
      .filter((e) => !e.del)
      .map((e) => {
        const raw = GM_getValue(CARD_PREFIX + e.hash, "");
        return raw ? { url: e.url, ...JSON.parse(raw) } : null;
      })
      .filter(Boolean);
  }

  /**
   * Due cards in the order they should be served.
   *
   * Two preferences compose, exactly as the server's findNextDue does: cards on
   * `preferOrigin` come first (a same-origin hop is a cheap navigation and no
   * context switch, and FSRS is indifferent to the order due cards clear in),
   * and WITHIN each group the user's own reviewOrder decides which end of the
   * due pile to take. Same-origin is a preference, not a filter: once that
   * origin is drained the rest of the deck follows.
   *
   * Both must match the server, or the next card would change depending on
   * whether you happened to be online.
   */
  /**
   * Due cards, best first.
   *
   * `focus` is the per-device review filter (see @lianki/core/reviewFocus).
   * Applying it needs the card's TITLE, which the index does not carry — it
   * holds only url/due/hash/del — so matching reads card records. That is why
   * the read moved inside the walk: it stops as soon as `limit` cards match,
   * instead of slicing first and reading a fixed window that a filter might
   * empty out.
   */
  getDueCards(limit = 10, preferOrigin = null, order = "newest", focus = null) {
    const now = new Date();
    const onOrigin = (e) => (preferOrigin !== null && originOf(e.url) === preferOrigin ? 1 : 0);
    // `!e.del` skips tombstones: a deleted card must not come back as due.
    const dir = order === "newest" ? -1 : 1;
    const candidates = this._index()
      .filter((e) => !e.del && new Date(e.due) <= now)
      .sort((a, b) => onOrigin(b) - onOrigin(a) || dir * (new Date(a.due) - new Date(b.due)));

    const out = [];
    for (const e of candidates) {
      if (out.length >= limit) break;
      const raw = GM_getValue(CARD_PREFIX + e.hash, "");
      if (!raw) continue;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      const card = { url: e.url, ...parsed };
      // A focused url matches on url or title, exactly as the server's
      // ?include= does — the two must agree or the cloud hands you a card the
      // local deck just filtered out.
      if (focus && !focusMatches(focus, { url: e.url, title: card.note?.title ?? card.title })) {
        continue;
      }
      out.push(card);
    }
    return out;
  }
}

class GMConfigStorage {
  getConfig() {
    const cfg = JSON.parse(GM_getValue("lk:config", "{}"));
    if (!cfg.lastSyncHLC) cfg.lastSyncHLC = null;
    if (!cfg.lastSyncTime) cfg.lastSyncTime = 0;
    return cfg;
  }
  setConfig(cfg) {
    GM_setValue("lk:config", JSON.stringify(cfg));
  }
  updateLastSync(hlc) {
    this.setConfig({ ...this.getConfig(), lastSyncHLC: hlc, lastSyncTime: Date.now() });
  }
}

class GMQueueStorage {
  getQueue() {
    return JSON.parse(GM_getValue("lk:queue", "[]"));
  }
  addToQueue(action, data, hlc) {
    const q = this.getQueue();
    q.push({
      id: Date.now() + Math.random(),
      action,
      data,
      hlc,
      retries: 0,
      createdAt: Date.now(),
    });
    GM_setValue("lk:queue", JSON.stringify(q));
  }
  removeFromQueue(id) {
    GM_setValue("lk:queue", JSON.stringify(this.getQueue().filter((e) => e.id !== id)));
  }
  updateQueueItem(id, updates) {
    GM_setValue(
      "lk:queue",
      JSON.stringify(this.getQueue().map((e) => (e.id === id ? { ...e, ...updates } : e))),
    );
  }
}

// ============================================================================
// GM→IndexedDB Sync (runs on lianki.com to expose cached cards to site UI)
// ============================================================================

/**
 * Apply deletions the site queued for us (see lib/local-purge.ts).
 *
 * GM storage is the copy this script serves cards FROM, and nothing else can
 * reach it: the site can delete from the cloud and from its IndexedDB mirror and
 * still be handed the same card back, because syncToSiteDB rebuilds that mirror
 * from here.
 */
// ── Review focus ───────────────────────────────────────────────────────────
// "Only piano cards, on this device, for now." Per-device on purpose: the
// preferences table syncs everywhere, and a mood is the opposite of that.
// GM storage is the one source of truth. lianki.com gets a read-only copy and
// changes it only through an explicit inbox message (@lianki/core/reviewFocus).
const FOCUS_GM_KEY = "lk:focus";

function readFocus() {
  try {
    return parseFocus(GM_getValue(FOCUS_GM_KEY, ""));
  } catch {
    return null;
  }
}

/** Userscript storage only: the panel runs on other people's sites. */
function writeFocus(focus) {
  try {
    if (focus) GM_setValue(FOCUS_GM_KEY, serializeFocus(focus));
    else GM_deleteValue(FOCUS_GM_KEY);
  } catch (e) {
    console.error("[Lianki] could not store the review focus:", e);
  }
}

/**
 * On lianki.com: apply the site's message, if it left one, then publish the
 * current focus as the site's read-only copy. A missing message changes
 * nothing, so an empty or stale copy can never clear a focus.
 */
function drainFocusInbox() {
  try {
    const msg = parseFocusInbox(localStorage.getItem(FOCUS_INBOX_KEY));
    localStorage.removeItem(FOCUS_INBOX_KEY);
    if (msg) writeFocus(msg.focus);
    const now = readFocus();
    if (now) localStorage.setItem(FOCUS_GM_KEY, serializeFocus(now));
    else localStorage.removeItem(FOCUS_GM_KEY);
  } catch {
    // Blocked site data: GM storage is unchanged, which is what matters.
  }
}

function drainPurgeQueue(cs) {
  let req;
  try {
    const raw = localStorage.getItem("lk:purge");
    if (!raw) return 0;
    req = JSON.parse(raw);
  } catch {
    return 0;
  }
  let removed = 0;
  try {
    if (req?.all) {
      removed = cs.deleteAllCards();
    } else if (Array.isArray(req?.urls)) {
      for (const url of req.urls) {
        // deleteCard writes a tombstone, so the next prefetch cannot undo this.
        // A hard delete here is what let the same card come back repeatedly.
        if (cs.getCard(url)) removed++;
        cs.deleteCard(url);
      }
    }
    localStorage.removeItem("lk:purge");
  } catch (err) {
    // Leave the queue in place: better to retry on the next visit than to drop
    // deletions and keep serving cards the user removed.
    console.error("[Lianki] purge failed:", err);
    return removed;
  }
  if (removed) console.log(`[Lianki] Purged ${removed} deleted cards from local storage`);
  return removed;
}

async function syncToSiteDB() {
  const cs = new GMCardStorage();
  drainPurgeQueue(cs);
  // Same hand-off, other direction of intent: lianki.com cannot write GM
  // storage, so a focus set in the site's "this browser only" section arrives
  // through localStorage and is adopted here.
  drainFocusInbox();
  // Retention sweep. A tombstone older than the window can no longer be
  // outvoting anything useful; keeping it forever would grow GM storage without
  // bound against the 2000-card cap.
  cs.purgeExpiredTombstones();
  // Tombstones stay OUT of the site mirror: the /data page lists what exists,
  // and the prune below removes any row whose card is now deleted.
  const index = cs._index().filter((e) => !e.del);
  const now = new Date();
  const dueCount = index.filter((e) => new Date(e.due) <= now).length;
  localStorage.setItem(
    "lk:status",
    JSON.stringify({
      version: GM_info?.script?.version ?? "?",
      cardCount: index.length,
      dueCount,
      lastSync: Date.now(),
    }),
  );
  // No early return on an empty index: an empty index is exactly what a "delete
  // all" produces, and that is when the mirror most needs clearing.
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("lianki-keyval", 1);
      req.onupgradeneeded = (e) => e.target.result.createObjectStore("keyval");
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error);
    });
    // Read the existing keys in their OWN transaction: awaiting anything inside
    // a readwrite transaction risks it auto-committing before the writes land.
    const existingKeys = await new Promise((resolve) => {
      const req = db.transaction("keyval", "readonly").objectStore("keyval").getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });

    const tx = db.transaction("keyval", "readwrite");
    const store = tx.objectStore("keyval");

    // Prune. This sync used to only put(), so a card deleted anywhere stayed in
    // the site's mirror forever and the /data page kept listing it. GM storage
    // is the source of truth here, so anything absent from the index is gone.
    const live = new Set(index.map((e) => "card:" + e.url));
    for (const key of existingKeys) {
      if (typeof key === "string" && key.startsWith("card:") && !live.has(key)) store.delete(key);
    }

    for (const entry of index) {
      const raw = GM_getValue(CARD_PREFIX + entry.hash, "");
      if (!raw) continue;
      const { note, hlc, dirty } = JSON.parse(raw);
      if (!note?.card) continue;
      store.put(
        {
          url: note.url || entry.url,
          title: note.title || note.url || entry.url,
          card: note.card,
          log: note.log || [],
          hlc: hlc || note.hlc,
          synced: !dirty,
        },
        "card:" + (note.url || entry.url),
      );
    }
    store.put(index.length, "meta:gm-count");
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = (e) => reject(e.target.error);
    });
    db.close();
    console.log(`[Lianki] Synced ${index.length} cards to site IndexedDB`);
  } catch (err) {
    // Not logFail(): syncToSiteDB lives outside main(), where logFail/warnOnce
    // are declared. Calling it here throws ReferenceError inside a catch block —
    // turning a handled failure into an unhandled one.
    console.error("[Lianki] site DB sync FAILED:", err);
  }
}

// ============================================================================
// Local FSRS Calculations (using bundled ts-fsrs)
// ============================================================================

class LocalFSRS {
  constructor(params = null) {
    this.Rating = Rating;
    this.params = params || generatorParameters({});
    this.scheduler = fsrs(this.params);
  }

  /**
   * Calculate review options for a card
   * Returns array of 4 options (Again, Hard, Good, Easy)
   */
  calculateOptions(card, now = new Date()) {
    const scheduleInfo = this.scheduler.repeat(card, now);

    return [
      {
        rating: 1,
        label: "Again",
        card: scheduleInfo[this.Rating.Again].card,
        log: scheduleInfo[this.Rating.Again].log,
        due: this.formatDue(scheduleInfo[this.Rating.Again].card.due),
      },
      {
        rating: 2,
        label: "Hard",
        card: scheduleInfo[this.Rating.Hard].card,
        log: scheduleInfo[this.Rating.Hard].log,
        due: this.formatDue(scheduleInfo[this.Rating.Hard].card.due),
      },
      {
        rating: 3,
        label: "Good",
        card: scheduleInfo[this.Rating.Good].card,
        log: scheduleInfo[this.Rating.Good].log,
        due: this.formatDue(scheduleInfo[this.Rating.Good].card.due),
      },
      {
        rating: 4,
        label: "Easy",
        card: scheduleInfo[this.Rating.Easy].card,
        log: scheduleInfo[this.Rating.Easy].log,
        due: this.formatDue(scheduleInfo[this.Rating.Easy].card.due),
      },
    ];
  }

  /**
   * Format due date as relative string
   */
  formatDue(dueDate) {
    const now = new Date();
    const diffMs = new Date(dueDate) - now;
    const diffMins = Math.round(diffMs / 60000);
    const diffHours = Math.round(diffMs / 3600000);
    const diffDays = Math.round(diffMs / 86400000);

    if (diffMins < 1) return "now";
    if (diffMins < 60) return `${diffMins}m`;
    if (diffHours < 24) return `${diffHours}h`;
    if (diffDays < 30) return `${diffDays}d`;

    const diffMonths = Math.round(diffDays / 30);
    if (diffMonths < 12) return `${diffMonths}mo`;

    const diffYears = Math.round(diffDays / 365);
    return `${diffYears}y`;
  }

  newCard() {
    const now = new Date();
    return {
      due: now,
      stability: 0,
      difficulty: 0,
      elapsed_days: 0,
      scheduled_days: 0,
      reps: 0,
      lapses: 0,
      state: 0, // State.New
      last_review: now,
    };
  }

  /**
   * Apply review to card
   */
  applyReview(card, rating, now = new Date()) {
    const scheduleInfo = this.scheduler.repeat(card, now);
    const ratingKey = [
      this.Rating.Manual,
      this.Rating.Again,
      this.Rating.Hard,
      this.Rating.Good,
      this.Rating.Easy,
    ][rating];

    return scheduleInfo[ratingKey];
  }
}

function main() {
  // Set global marker so web UI knows userscript is installed
  window.LIANKI_USERSCRIPT_INSTALLED = true;
  const clearPresence = publishUserscriptVersion(
    document.documentElement,
    location.origin,
    GM_info?.script?.version,
  );

  // ── Origin ─────────────────────────────────────────────────────────────────
  // Auto-detected from @downloadURL.
  // Normalize www.lianki.com → bare lianki.com: apex is the canonical host
  // (middleware.ts 308s www → apex), and session cookies bind to the exact
  // hostname the user logged in on. Copies installed before v2.23.18 carry the
  // old www @downloadURL, so this rewrite repairs them without a reinstall.
  const ORIGIN = (() => {
    try {
      const u = new URL(GM_info?.script?.downloadURL || "");
      if (u.hostname === "www.lianki.com") u.hostname = "lianki.com";
      return u.origin;
    } catch {
      return "https://lianki.com";
    }
  })();

  // ── URL normalization ───────────────────────────────────────────────────────
  /** The url without its `#fragment` — what decides same-document navigation. */
  function stripFragment(href) {
    const i = href.indexOf("#");
    return i === -1 ? href : href.slice(0, i);
  }

  function normalizeUrl(href) {
    try {
      const u = new URL(href);
      // youtu.be/ID → youtube.com/watch?v=ID
      if (u.hostname === "youtu.be") {
        const id = u.pathname.slice(1);
        u.hostname = "www.youtube.com";
        u.pathname = "/watch";
        u.searchParams.set("v", id);
      }
      // m.example.com → www.example.com
      if (u.hostname.startsWith("m.")) u.hostname = "www." + u.hostname.slice(2);
      // Strip YouTube playlist position (index changes when playlist is reordered)
      if (u.hostname.endsWith("youtube.com") && u.pathname === "/watch")
        u.searchParams.delete("index");
      // Strip tracking, session & display-preference params
      for (const p of [
        "si",
        "pp",
        "feature",
        "ref",
        "source",
        "theme",
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "fbclid",
        "gclid",
        "mc_cid",
        "mc_eid",
        "igshid",
      ])
        u.searchParams.delete(p);
      u.searchParams.sort();
      return u.toString();
    } catch {
      return href;
    }
  }

  // On the Lianki site itself: sync GM cards to IndexedDB for offline display, then exit.
  // Match www too — it 308s to apex, but a stale tab can still be sitting on it —
  // and the preview build (same data), so its /data page sees this script too.
  const originHost = new URL(ORIGIN).hostname;
  if (
    location.hostname === originHost ||
    location.hostname === "www." + originHost ||
    location.hostname === "preview." + originHost
  ) {
    // Site mode shows no floating control, so /troubleshooting sees this script by
    // its version on <html>: published on lianki.com's own origins only.
    const clearPresence = publishUserscriptVersion(
      document.documentElement,
      location.origin,
      GM_info?.script?.version,
    );
    // This browser's debug-mode switch is the partner's opt-in on other sites.
    mirrorPartnerSwitch(localStorage, GM_setValue);
    // Li chat from the pill (docs/userscript-li-chat.md): this account's flag, kept for
    // other sites; read again when the tab is back in view or /dev/flags changes it.
    const unwatchPillChat = watchPillChatFlag({
      origin: ORIGIN,
      gmFetch,
      getValue: GM_getValue,
      setValue: GM_setValue,
    });
    // This device's review filters, read on other sites (lib/review-filters.ts).
    const mirrorFilters = () => mirrorReviewFilters(localStorage, GM_setValue);
    mirrorFilters();
    window.addEventListener(REVIEW_FILTERS_EVENT, mirrorFilters);
    const syncTimer = setTimeout(() => syncToSiteDB(), 500);
    const portable = startPortableLi({
      gm: { getValue: GM_getValue, setValue: GM_setValue },
      doc: document,
      win: window,
      origin: ORIGIN,
      hostOrigin: location.origin,
      top: window.self === window.top,
      call: pageChatHttpClient(ORIGIN, location.origin, GM_xmlhttpRequest as never),
      watch: portableWatch,
    });
    return () => {
      clearPresence();
      clearTimeout(syncTimer);
      window.removeEventListener(REVIEW_FILTERS_EVENT, mirrorFilters);
      unwatchPillChat();
      portable.destroy();
    };
  }

  const ac = new AbortController();
  const { signal } = ac;

  // Every interval must be revocable. unload_Lianki() aborted the controller —
  // which unhooks listeners registered with { signal } — but left setInterval
  // timers running. Each re-entry (hot reload, or a manager re-injecting the
  // script) therefore stacked another generation of timers still executing the
  // OLD closure: a 30 s sync firing every 5 s, logging messages from code that
  // had already been replaced.
  const intervals = [];
  const addInterval = (fn, ms) => {
    const id = setInterval(fn, ms);
    intervals.push(id);
    return id;
  };

  // ── Constants ──────────────────────────────────────────────────────────────
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

  // User preferences (loaded from API).
  //
  // The shape must match what GET /api/preferences actually returns, which is
  // `{ mobileExcludePatterns }`. This used to declare the long-deprecated
  // `mobileExcludeDomains`, which the API stopped sending — so it read back
  // undefined and every filter the user configured on /preferences was silently
  // dropped before it reached the server.
  let userPreferences = {
    mobileExcludePatterns: [], // default: no filters
  };

  // Load preferences on startup (called after api() is defined)
  /** Next-card order from the cached preferences; defaults to the classic order. */
  const reviewOrder = () => (userPreferences?.reviewOrder === "oldest" ? "oldest" : "newest");

  /**
   * Is watch tracking switched on?
   *
   * Only an explicit `false` turns it off: the preference arrives from a cache
   * that may predate the setting, and treating "not yet known" as off would
   * silently stop recording for everyone until the first fetch landed.
   *
   * WATCH_REQUIRE_VISIBLE / WATCH_REQUIRE_AUDIBLE decide what counts once
   * recording is on. This decides whether to record at all, which is the thing
   * a user — and a store reviewer — can actually ask for.
   */
  const watchTrackingOn = () => userPreferences?.watchTracking !== false;

  /**
   * A title without its notification prefix, by the account's rules, which reach
   * this page through the preferences cache (docs/title-clean.md). Those rules
   * are untrusted here, on any site: they run through a matcher with no RegExp
   * and no backtracking, and a bad one is skipped.
   */
  const cleanedTitle = (title, url) =>
    cleanTitle(title, { url, rules: activeTitleRules(userPreferences?.titleRules) });
  /** This page's title, as it is saved and shown. */
  const pageTitle = () => cleanedTitle(document.title, location.href);

  async function loadPreferences() {
    try {
      const cached = GM_getValue("lk:preferences", "");
      if (cached) {
        const { data, ts } = JSON.parse(cached);
        // Use cached if less than 1 hour old
        if (Date.now() - ts < 60 * 60 * 1000) {
          userPreferences = data;
          return;
        }
      }

      // Fetch fresh preferences
      const prefs = await api("/api/preferences");
      userPreferences = prefs;
      GM_setValue("lk:preferences", JSON.stringify({ data: prefs, ts: Date.now() }));
    } catch (err) {
      console.log("[Lianki] Failed to load preferences, using defaults:", err);
    }
  }

  // ── State ──────────────────────────────────────────────────────────────────
  let state = {
    phase: "idle",
    noteId: null,
    options: null,
    error: null,
    message: null,
    notes: "",
    notesSynced: true,
  };
  let fab = null;
  // Li chat from the pill (docs/userscript-li-chat.md): flag-gated, asks per site first.
  const liChat = pillChat({
    origin: ORIGIN,
    chatRequest: GM_xmlhttpRequest as never,
    // 随身Li's chat window where the lianki.com frame is refused: the main site's
    // DebugChat bundled into this script (no fetch, no eval), run only when it opens.
    portableUi: portableUiBundled({
      factory: portableWindow,
      chatStrings: portableChatStrings,
      site: location.origin,
      getValue: GM_getValue,
      setValue: GM_setValue,
      deleteValue: GM_deleteValue,
      report: (what, detail) => console.debug(`[Lianki] ${what}: ${detail}`),
    }),
    watch: portableWatch,
    signal,
    gmFetch,
    pageFetch: pageChatFetch(ORIGIN, location.origin, GM_xmlhttpRequest as never),
    getValue: GM_getValue,
    setValue: GM_setValue,
    info: GM_info,
    report: (what, detail) => console.debug(`[Lianki] ${what}: ${detail}`),
  });
  let dialog = null;
  let prefetchedNextUrl = null; // populated while user reads current card
  let prefetchLink = null; // <link rel="prefetch"> element for next page
  let videoObserver = null; // MutationObserver for video presence

  // ── Auto-update ────────────────────────────────────────────────────────────
  const CURRENT_VERSION = GM_info?.script?.version ?? "0.0.0";
  let updatePrompted = false;

  function isNewerVersion(a, b) {
    const seg = (v) => v.split(".").map((n) => parseInt(n) || 0);
    const [aa, ab, ac2] = seg(a);
    const [ba, bb, bc] = seg(b);
    return aa !== ba ? aa > ba : ab !== bb ? ab > bb : ac2 > bc;
  }

  function checkVersion(r) {
    if (updatePrompted) return;
    const sv = r.headers.get("x-lianki-version");
    if (sv && isNewerVersion(sv, CURRENT_VERSION)) {
      updatePrompted = true;
      window.open(`${ORIGIN}/lianki.user.js`, "_blank");
    }
  }

  // ── Fetch ──────────────────────────────────────────────────────────────────
  // Inline wrapper around GM_xmlhttpRequest — avoids gm-fetch's set-cookie
  // header bug that throws on strict mobile environments.
  function gmFetch(url, opts = {}) {
    return new Promise((resolve, reject) => {
      const token = GM_getValue("lk:token", "");
      const headers = { ...opts.headers };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      GM_xmlhttpRequest({
        method: (opts.method || "GET").toUpperCase(),
        url: String(url),
        headers,
        data: opts.body ?? undefined,
        withCredentials: opts.credentials === "include",
        // GM_xmlhttpRequest predates AbortSignal; a caller that must not hang
        // passes `timeout` instead.
        ...(opts.timeout ? { timeout: opts.timeout } : {}),
        onload(resp) {
          const hdrs = {};
          for (const line of resp.responseHeaders.split("\r\n")) {
            const i = line.indexOf(": ");
            if (i > 0) {
              const name = line.slice(0, i).toLowerCase();
              if (name !== "set-cookie") hdrs[name] = line.slice(i + 2);
            }
          }
          resolve({
            ok: resp.status >= 200 && resp.status < 300,
            status: resp.status,
            headers: { get: (n) => hdrs[n.toLowerCase()] ?? null },
            json() {
              try {
                return Promise.resolve(JSON.parse(resp.responseText));
              } catch {
                const preview = resp.responseText.slice(0, 120).replace(/\s+/g, " ").trim();
                const err = new Error(`Login required (got: ${preview})`);
                err.details = resp.responseText.slice(0, 2000);
                err.statusCode = resp.status;
                return Promise.reject(err);
              }
            },
            text: () => Promise.resolve(resp.responseText),
          });
        },
        onerror() {
          reject(new Error("Network error"));
        },
        ontimeout() {
          reject(new Error("Request timed out"));
        },
        onabort() {
          reject(new Error("Request aborted"));
        },
      });
    });
  }

  /**
   * Where the cards the dialog is showing actually live.
   *
   * The dialog never said. A signed-out visitor and a signed-in one saw an
   * identical panel, so "did that review reach my account?" had no answer short
   * of opening /data. `cloud` means the last API call was authenticated, `local`
   * means it answered 401/403 (guest), `offline` means it never answered.
   */
  function storeBadge(store) {
    if (store === "cloud") return { icon: "\u2601\uFE0F", title: US.syncedCloud };
    if (store === "offline") {
      return { icon: "\uD83D\uDCF4", title: US.savedOffline };
    }
    return {
      icon: "\uD83D\uDCBE",
      title: US.savedLocal,
    };
  }

  /** Cards at or past their due date. Mirrors the /data mirror's own count. */
  function dueCountFromIndex(index, now) {
    if (!Array.isArray(index)) return 0;
    const t = now instanceof Date ? now.getTime() : Date.now();
    return index.filter((e) => e && !e.del && new Date(e.due).getTime() <= t).length;
  }

  // ── API ────────────────────────────────────────────────────────────────────
  // Last known store, shown in the dialog header. Updated from api() outcomes
  // rather than probed: every call already proves which one is in play.
  let cardStore = "local";
  /** A rejection carrying no HTTP status never reached the server. */
  const markStoreFromError = (err) => {
    if (!err?.status) cardStore = "offline";
  };
  const api = (path, opts = {}) =>
    gmFetch(`${ORIGIN}${path}`, { credentials: "include", ...opts })
      .then((r) => {
        cardStore = r.status === 401 || r.status === 403 ? "local" : "cloud";
        // Every error names the request that produced it. A bare "HTTP 500" from
        // one of several background sync loops is undiagnosable — you cannot tell
        // which endpoint failed, so it takes a round trip just to learn where to
        // look. The method+path costs nothing and answers that immediately.
        const what = `${(opts.method || "GET").toUpperCase()} ${ORIGIN}${path}`;
        if (r.status === 401) {
          const e = new Error(`Login required (${what})`);
          e.status = 401;
          throw e;
        }
        if (!r.ok) {
          const status = r.status;
          return r
            .json()
            .catch(() => null)
            .then((body) => {
              // Fold the server's own explanation into the message, not just onto
              // a side property. Production Next hides the real error behind a
              // digest/errorId, and that id is the ONLY way to find it in the
              // runtime logs — but it lived on `details`, which the console and
              // the error reporter never printed. A 500 was therefore reported as
              // a bare status with the one piece of correlating information
              // silently dropped.
              const detail = body?.errorId ? `Error ID: ${body.errorId}` : body?.error;
              const e = new Error(`HTTP ${status} — ${what}${detail ? ` — ${detail}` : ""}`);
              // `status` and `body` let callers tell a permanent failure from a
              // transient one. Without them only 401 carried a status, so the sync
              // queue could not distinguish "will never succeed" from "try again
              // later" and retried both — see tryBackgroundSync.
              e.status = status;
              e.body = body;
              if (detail) e.details = detail;
              throw e;
            });
        }
        checkVersion(r);
        return r.json();
      })
      .catch((err) => {
        markStoreFromError(err);
        throw err;
      });

  // Signed-out is a stable condition, not an incident. Without this, every page
  // load logs the same "Login required" for each endpoint forever — unactionable
  // noise that buries real errors. Same stand-down already used for a server
  // missing /api/fsrs/watch.
  const loggedOnce = new Set();
  const warnOnce = (key, ...args) => {
    if (loggedOnce.has(key)) return;
    loggedOnce.add(key);
    console.warn(...args);
  };
  const isAuthError = (err) => err?.status === 401 || /Login required/i.test(String(err?.message));

  /**
   * Log a background failure.
   *
   * Being signed out is a stable state, not an incident: it is reported once per
   * subsystem and then stays quiet, because repeating it every 30 s buries the
   * errors that DO need attention. Anything else is a real error and logs every
   * time, naming what it was doing.
   */
  const logFail = (key, doing, err) => {
    if (isAuthError(err))
      warnOnce(`auth:${key}`, `[Lianki] Not signed in — ${doing} is local-only.`);
    else console.error(`[Lianki] ${doing} FAILED:`, err);
  };

  // ── Cache (keyv-style, GM_setValue as cross-origin storage adapter) ────────
  function gmCache(key, ttlMs, fn) {
    try {
      const raw = GM_getValue(key);
      if (raw) {
        const { v, exp } = JSON.parse(raw);
        if (Date.now() < exp) return Promise.resolve(v);
      }
    } catch {}
    return fn().then((v) => {
      GM_setValue(key, JSON.stringify({ v, exp: Date.now() + ttlMs }));
      return v;
    });
  }

  function gmCacheInvalidate(key) {
    GM_setValue(key, "");
  }

  // ── API helpers ────────────────────────────────────────────────────────────
  const noteKey = (url) => `lk:note:${url}`;

  // Cache addNote by normalized URL for 10 min — skips round-trip on repeat visits
  const addNote = (url, title) =>
    gmCache(noteKey(url), 10 * 60 * 1000, () =>
      api("/api/fsrs/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, title }),
      }),
    );

  /** `&include=` for the server, so a cloud-picked card honours the focus. */
  const buildFocusParam = () => {
    const focus = readFocus();
    return focus ? `&include=${encodeURIComponent(focus.query)}` : "";
  };

  // Build the excludeDomains query param used to filter the next card.
  //
  // The server matches these as plain substrings of the card URL, so `domain`
  // and `url` patterns both map onto it. `title` patterns and `isRegex` cannot
  // be expressed in this wire format — the server escapes what it receives —
  // so they are skipped here rather than sent and silently mismatched. See the
  // Backlog entry in TODO.md for carrying the full pattern set.
  const buildExcludeDomainsParam = () => {
    const patterns = deviceFilters(
      GM_getValue(REVIEW_FILTERS_KEY, ""),
      isMobile,
      userPreferences.mobileExcludePatterns,
    );
    const values = patterns
      .filter((p) => p && p.enabled !== false && !p.isRegex)
      .filter((p) => p.type === "domain" || p.type === "url")
      .map((p) => String(p.pattern || "").trim())
      // A comma would split into two bogus entries on the server side.
      .filter((p) => p && !p.includes(","));
    if (values.length === 0) return "";
    return `&excludeDomains=${values.map(encodeURIComponent).join(",")}`;
  };

  const saveNotes = (id, notes) =>
    api(`/api/fsrs/notes?id=${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes }),
    });
  const getOptions = (id) => api(`/api/fsrs/options?id=${encodeURIComponent(id)}`);
  const submitReview = (id, rating) =>
    api(
      `/api/fsrs/review/${rating}/?id=${encodeURIComponent(id)}` +
        `${buildExcludeDomainsParam()}${buildFocusParam()}`,
    );
  /** Explicit restore: the only write allowed to revive a deleted url. */
  const restoreNote = (url, title) =>
    api("/api/fsrs/add", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, title, restore: true }),
    });

  // Both id AND url: the id can be stale (a row deleted and re-added by
  // addNote returns with a fresh uuid), and the server falls back to the url
  // rather than answering "note not found" while the local tombstone lands.
  const deleteNote = (id, url) =>
    api(
      `/api/fsrs/delete?id=${encodeURIComponent(id)}` +
        `${url ? `&url=${encodeURIComponent(url)}` : ""}${buildExcludeDomainsParam()}`,
    );
  const getNextUrl = () => {
    const excludeUrl = `&excludeUrl=${encodeURIComponent(normalizeUrl(location.href))}`;
    return api(
      `/api/fsrs/next-url?${buildExcludeDomainsParam().slice(1)}${excludeUrl}${buildFocusParam()}`,
    );
  };

  // ── Helpers ────────────────────────────────────────────────────────────────
  const btn = (bg, extra = "") =>
    `all:initial;display:inline-block;box-sizing:border-box;background:${bg};color:${bg === "transparent" ? "var(--lk-fg)" : "#eee"};border:none;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:13px;font-family:system-ui,sans-serif;min-width:60px;line-height:1.5;text-align:center;${extra}`;

  // Prefetch next page for faster navigation
  function prefetchNextPage(pageUrl) {
    if (!pageUrl) return;

    // Remove old prefetch link if exists
    if (prefetchLink) {
      prefetchLink.remove();
      prefetchLink = null;
    }

    // Create and append new prefetch link
    prefetchLink = document.createElement("link");
    prefetchLink.rel = "prefetch";
    prefetchLink.href = pageUrl;
    prefetchLink.as = "document";
    document.head.appendChild(prefetchLink);
    console.log("[Lianki] Prefetching next page:", pageUrl);
  }

  // ── UI: combined FAB + speed controls ─────────────────────────────────────
  function createUI() {
    const uiRoot = document.body ?? document.documentElement;
    const container = document.createElement("div");
    Object.assign(container.style, {
      position: "fixed",
      zIndex: "2147483647",
      display: "flex",
      gap: "0",
      alignItems: "center",
      userSelect: "none",
      WebkitTouchCallout: "none",
      touchAction: "none",
      background: "rgba(20,20,20,0.82)",
      borderRadius: "999px",
      boxShadow: "0 2px 8px rgba(0,0,0,0.4)",
      backdropFilter: "blur(6px)",
      WebkitBackdropFilter: "blur(6px)",
      overflow: "hidden",
    });

    let isDragged = false;
    const BTN_BASE =
      "border:none;cursor:pointer;background:transparent;color:#eee;" +
      "padding:10px 14px;font-size:15px;font-weight:bold;touch-action:manipulation;" +
      "transition:background 0.2s;";
    const BTN_HOVER = "background:rgba(255,255,255,0.1);";
    const makeBtn = (text, title, action) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = title;
      b.style.cssText = BTN_BASE;
      b.addEventListener("mouseenter", () => {
        if (!isDragged) b.style.background = "rgba(255,255,255,0.1)";
      });
      b.addEventListener("mouseleave", () => {
        b.style.background = "transparent";
      });
      b.addEventListener("click", (e) => {
        if (isDragged) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        action();
      });
      return b;
    };

    const slowerBtn = makeBtn("⏪", US.slower, () => pardon(-3, 0.7));
    const liankiBtn = makeBtn("🔖", US.liCards, () => (dialog ? closeDialog() : openDialog()));
    // A stable marker for /troubleshooting: the icon changes (🔖, 📗, a rating), this does not.
    liankiBtn.setAttribute(USERSCRIPT_CONTROL_ATTRIBUTE, "card");
    const fasterBtn = makeBtn("⏩", US.faster, () => pardon(0, 1.2));

    // Add separators between buttons
    const makeSeparator = () => {
      const sep = document.createElement("div");
      sep.style.cssText =
        "width:1px;height:24px;background:rgba(255,255,255,0.15);align-self:center;";
      return sep;
    };

    container.append(slowerBtn, makeSeparator(), liankiBtn, makeSeparator(), fasterBtn);

    // Li chat (docs/userscript-li-chat.md): shown only with the flag on for this
    // account and not on a "never" site. A trusted tap only: the page cannot
    // open it by script (el.click() or a dispatched event is not trusted).
    const liSep = makeSeparator();
    const liBtn = document.createElement("button");
    liBtn.type = "button";
    liBtn.textContent = "Li";
    liBtn.title = liChat.strings.liTitle;
    liBtn.setAttribute("aria-label", liChat.strings.liTitle);
    liBtn.style.cssText = BTN_BASE;
    liBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isDragged || !e.isTrusted) return;
      void liChat
        .open()
        .then(updateLiEntry)
        .catch((err) => console.error("[Lianki] Li chat failed:", err));
    });
    const updateLiEntry = () => {
      const show = liChat.entry() !== "hidden" ? "" : "none";
      liSep.style.display = show;
      liBtn.style.display = show;
    };
    updateLiEntry();
    // Another tab may have changed the flag or a site's decision.
    document.addEventListener(
      "visibilitychange",
      () => document.visibilityState === "visible" && updateLiEntry(),
      { signal },
    );
    container.append(liSep, liBtn);
    if (liChat.flagOn() && typeof GM_registerMenuCommand === "function")
      GM_registerMenuCommand(liChat.strings.sitesMenu, () => {
        const m = liChat.manage(() => updateLiEntry());
        void m.closed.then(updateLiEntry);
      });

    // 🔖 means "add this page"; 📗 means it already has a card. Checked on a
    // timer rather than hooked into every add/delete/sync/SPA-navigation path:
    // one cached GM read per second is cheap and can't miss a change.
    let pageHasCard = false;
    const updateLiankiIcon = () => {
      let hasCard = false;
      try {
        hasCard = offlineReady && !!cardStorage.getCard(normalizeUrl(location.href));
      } catch {}
      pageHasCard = hasCard;
      if (swipeRating) return; // the button is showing the swipe's rating
      const icon = hasCard ? "📗" : "🔖";
      if (liankiBtn.textContent !== icon) {
        liankiBtn.textContent = icon;
        liankiBtn.title = hasCard ? US.reviewCard : US.addCard;
      }
    };
    addInterval(updateLiankiIcon, 1000);

    // Hide/show video control buttons based on video presence
    const updateVideoButtonVisibility = () => {
      const hasVideo = document.querySelector("video,audio") !== null;
      const display = hasVideo ? "" : "none";
      slowerBtn.style.display = display;
      fasterBtn.style.display = display;
      // Also hide separators when video buttons are hidden
      const separators = container.querySelectorAll("div");
      if (hasVideo) {
        separators[0].style.display = "";
        separators[1].style.display = "";
      } else {
        separators[0].style.display = "none";
        separators[1].style.display = "none";
      }
    };

    // Update border radius based on edge proximity
    const EDGE_THRESHOLD = 5; // pixels from edge to remove radius
    const updateBorderRadius = () => {
      const r = container.getBoundingClientRect();
      const atLeft = r.left <= EDGE_THRESHOLD;
      const atRight = r.right >= window.innerWidth - EDGE_THRESHOLD;
      const atTop = r.top <= EDGE_THRESHOLD;
      const atBottom = r.bottom >= window.innerHeight - EDGE_THRESHOLD;

      let radius = "999px";
      if (atLeft && atTop)
        radius = "0 999px 999px 0"; // top-left corner
      else if (atRight && atTop)
        radius = "999px 0 0 999px"; // top-right corner
      else if (atLeft && atBottom)
        radius = "0 999px 999px 0"; // bottom-left corner
      else if (atRight && atBottom)
        radius = "999px 0 0 999px"; // bottom-right corner
      else if (atLeft)
        radius = "0 999px 999px 0"; // left edge
      else if (atRight)
        radius = "999px 0 0 999px"; // right edge
      else if (atTop)
        radius = "0 0 999px 999px"; // top edge
      else if (atBottom) radius = "999px 999px 0 0"; // bottom edge

      container.style.borderRadius = radius;
    };

    // Constrain position within screen bounds
    const constrainPosition = () => {
      const r = container.getBoundingClientRect();
      const currentLeft = parseInt(container.style.left) || r.left;
      const currentTop = parseInt(container.style.top) || r.top;
      const newLeft = Math.max(0, Math.min(window.innerWidth - r.width, currentLeft));
      const newTop = Math.max(0, Math.min(window.innerHeight - r.height, currentTop));

      if (newLeft !== currentLeft || newTop !== currentTop) {
        container.style.right = "auto";
        container.style.bottom = "auto";
        container.style.left = newLeft + "px";
        container.style.top = newTop + "px";
      }
      updateBorderRadius();
    };

    // Initial check
    updateVideoButtonVisibility();

    // Watch for video elements being added/removed
    videoObserver = new MutationObserver(updateVideoButtonVisibility);
    videoObserver.observe(uiRoot, {
      childList: true,
      subtree: true,
    });

    // Handle window resize
    window.addEventListener("resize", constrainPosition, { signal });

    // The pill only moves after a long press, so a quick swipe or a click that
    // slips a few pixels never drags it away by accident.
    const LONG_PRESS_MS = 400;
    let dragging = false; // pointer is down on the pill
    let armed = false; // long press fired: the pill follows the pointer
    let pressTimer = 0;
    let moved = false; // the pill has followed the pointer this press
    // On a page that has a card, a plain drag is a quick review instead:
    // ← Again, ↓ Hard, → Easy. ↑ opens the full review dialog, like a click.
    const SWIPE_MIN = 40;
    const SWIPE_UP = -1;
    const SWIPE_RATINGS = { left: 1, down: 2, right: 4, up: SWIPE_UP };
    const RATING_LABELS = { 1: US.again, 2: US.hard, 4: US.easy, [SWIPE_UP]: US.open };
    let swiping = false;
    let swipeRating = 0;
    const swipeDirection = (dx, dy) => {
      if (Math.hypot(dx, dy) < SWIPE_MIN) return null;
      if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? "left" : "right";
      return dy < 0 ? "up" : "down";
    };
    const quickReview = async (rating) => {
      if (!dialog) openDialog();
      // A cached card reaches "reviewing" at once; a server round-trip may not.
      for (let i = 0; i < 50 && state?.phase !== "reviewing"; i++)
        await new Promise((r) => setTimeout(r, 100));
      if (state?.phase === "reviewing") await doReview(rating);
    };
    let startX = 0,
      startY = 0,
      startLeft = 0,
      startTop = 0;

    const initDrag = (clientX, clientY) => {
      isDragged = false;
      armed = false;
      swiping = false;
      swipeRating = 0;
      updateLiankiIcon();
      dragging = true;
      startX = clientX;
      startY = clientY;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        if (!dragging) return;
        armed = true;
        // Swallow the click that ends this press, even if the pill never moves.
        isDragged = true;
        container.style.transform = "scale(1.08)";
        container.style.boxShadow = "0 4px 16px rgba(0,0,0,0.55)";
        navigator.vibrate?.(20);
      }, LONG_PRESS_MS);
    };
    const moveDrag = (clientX, clientY) => {
      if (!dragging) return;
      const dx = clientX - startX,
        dy = clientY - startY;
      if (!armed) {
        // Moving before the long press fires cancels it: the press becomes a
        // review swipe on a page with a card, and nothing otherwise.
        if (!swiping && Math.abs(dx) + Math.abs(dy) > 6) {
          clearTimeout(pressTimer);
          if (pageHasCard) {
            swiping = true;
            isDragged = true; // the release is not a click
          } else dragging = false;
        }
        if (swiping) {
          const dir = swipeDirection(dx, dy);
          swipeRating = dir ? SWIPE_RATINGS[dir] : 0;
          liankiBtn.textContent = swipeRating ? RATING_LABELS[swipeRating] : "📗";
        }
        return;
      }
      if (!moved) {
        moved = true;
        const r = container.getBoundingClientRect();
        container.style.right = "auto";
        container.style.bottom = "auto";
        startLeft = clientX - r.width / 2;
        startTop = clientY - r.height / 2;
        startX = clientX;
        startY = clientY;
      }
      const r = container.getBoundingClientRect();
      const newLeft = startLeft + (clientX - startX);
      const newTop = startTop + (clientY - startY);
      container.style.left = Math.max(0, Math.min(window.innerWidth - r.width, newLeft)) + "px";
      container.style.top = Math.max(0, Math.min(window.innerHeight - r.height, newTop)) + "px";
      updateBorderRadius();
    };
    const stopDrag = () => {
      clearTimeout(pressTimer);
      if (moved) {
        GM_setValue(
          "lianki_pos",
          JSON.stringify({ x: parseInt(container.style.left), y: parseInt(container.style.top) }),
        );
        updateBorderRadius();
      }
      if (armed) {
        container.style.transform = "";
        container.style.boxShadow = "0 2px 8px rgba(0,0,0,0.4)";
      }
      const rating = swipeRating;
      dragging = false;
      armed = false;
      moved = false;
      swiping = false;
      swipeRating = 0;
      updateLiankiIcon();
      if (rating === SWIPE_UP) dialog || openDialog();
      else if (rating) quickReview(rating);
    };

    container.addEventListener(
      "touchstart",
      (e) => initDrag(e.touches[0].clientX, e.touches[0].clientY),
      { passive: true },
    );
    container.addEventListener(
      "touchmove",
      (e) => {
        if (armed || swiping) e.preventDefault();
        if (dragging) moveDrag(e.touches[0].clientX, e.touches[0].clientY);
      },
      { passive: false },
    );
    container.addEventListener("touchend", stopDrag, { passive: true });
    container.addEventListener("touchcancel", stopDrag, { passive: true });
    // A long press would otherwise open the browser's context menu or callout.
    container.addEventListener("contextmenu", (e) => e.preventDefault());
    container.addEventListener("mousedown", (e) => {
      initDrag(e.clientX, e.clientY);
      const onMove = (ev) => moveDrag(ev.clientX, ev.clientY);
      const onUp = () => {
        stopDrag();
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    uiRoot.appendChild(container);
    // Load saved position after mount so getBoundingClientRect gives real width
    try {
      const saved = JSON.parse(GM_getValue("lianki_pos", "null"));
      if (saved) {
        const r = container.getBoundingClientRect();
        const x = Math.max(0, Math.min(window.innerWidth - r.width, saved.x));
        const y = Math.max(0, Math.min(window.innerHeight - r.height, saved.y));
        container.style.right = "auto";
        container.style.bottom = "auto";
        container.style.left = x + "px";
        container.style.top = y + "px";
      } else {
        container.style.right = "12px";
        container.style.bottom = "20px";
      }
    } catch {
      container.style.right = "12px";
      container.style.bottom = "20px";
    }

    // Set initial border radius based on position
    updateBorderRadius();

    return container;
  }

  // ── Dialog ─────────────────────────────────────────────────────────────────
  function mountDialog() {
    // Create shadow host for complete CSS isolation
    const shadowHost = document.createElement("div");
    shadowHost.style.cssText = "all: initial; position: fixed; z-index: 2147483647;";

    const shadow = shadowHost.attachShadow({ mode: "open" });

    // Add base reset styles in shadow DOM
    const styleReset = document.createElement("style");
    styleReset.textContent = `
      * { all: initial; box-sizing: border-box; }
      *:before, *:after { all: initial; box-sizing: border-box; }
      style { display: none !important; }
      :host {
        --lk-bg: #1e1e1e;
        --lk-fg: #eeeeee;
        --lk-shadow: 0 8px 32px rgba(0,0,0,0.6);
        --lk-input-bg: #222222;
        --lk-input-fg: #dddddd;
        --lk-input-border: #444444;
        --lk-muted: #aaaaaa;
        --lk-backdrop: rgba(0,0,0,0.75);
        --lk-error: #ff8a80;
        --lk-success: #69f0ae;
      }
      @media (prefers-color-scheme: light) {
        :host {
          --lk-bg: #ffffff;
          --lk-fg: #111111;
          --lk-shadow: 0 8px 32px rgba(0,0,0,0.15);
          --lk-input-bg: #f0f0f0;
          --lk-input-fg: #333333;
          --lk-input-border: #cccccc;
          --lk-muted: #666666;
          --lk-backdrop: rgba(0,0,0,0.5);
          --lk-error: #b71c1c;
          --lk-success: #1b5e20;
        }
      }
    `;
    shadow.appendChild(styleReset);

    const backdrop = document.createElement("div");
    Object.assign(backdrop.style, {
      all: "initial",
      position: "fixed",
      inset: "0",
      background: "var(--lk-backdrop)",
      zIndex: "2147483645",
    });
    backdrop.addEventListener("click", closeDialog);

    const el = document.createElement("div");
    el.tabIndex = -1;
    Object.assign(el.style, {
      all: "initial",
      position: "fixed",
      zIndex: "2147483646",
      top: "50%",
      left: "50%",
      transform: "translate(-50%,-50%)",
      background: "var(--lk-bg)",
      color: "var(--lk-fg)",
      borderRadius: "12px",
      padding: "20px 24px",
      minWidth: "320px",
      maxWidth: "min(480px, 90vw)",
      maxHeight: "90vh",
      overflowY: "auto",
      boxShadow: "var(--lk-shadow)",
      fontFamily: "system-ui,sans-serif",
      fontSize: "14px",
      outline: "none",
      lineHeight: "1.5",
      boxSizing: "border-box",
    });

    shadow.appendChild(backdrop);
    shadow.appendChild(el);
    document.body.appendChild(shadowHost);

    el._backdrop = backdrop;
    el._shadowHost = shadowHost;
    return el;
  }

  function renderDialog() {
    if (!dialog) return;
    const { phase, options, error, message } = state;

    while (dialog.lastChild) dialog.removeChild(dialog.lastChild);

    // Add global style reset for all child elements
    const globalStyle = document.createElement("style");
    globalStyle.textContent = `
      * { font-family: system-ui, sans-serif; box-sizing: border-box; }
      div, span, button, a { all: revert; }
      button { cursor: pointer; }
    `;
    dialog.appendChild(globalStyle);

    // Header
    const header = document.createElement("div");
    Object.assign(header.style, {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: "16px",
    });
    const titleSpan = document.createElement("span");
    Object.assign(titleSpan.style, { fontWeight: "700", fontSize: "16px" });
    titleSpan.textContent = "🔖 LiCards";

    // Where the cards live, and how many are waiting. Both were invisible: the
    // panel looked the same signed in or out, and the only way to see the queue
    // was to finish it.
    const badge = document.createElement("span");
    const { icon, title } = storeBadge(cardStore);
    const due = offlineReady ? dueCountFromIndex(cardStorage._index(), new Date()) : null;
    const activeFocus = readFocus();
    const focusText = activeFocus ? ` · 🎯 ${activeFocus.query}` : "";
    badge.textContent = (due === null ? icon : `${icon} ${fillUs(US.due, { n: due })}`) + focusText;
    badge.title =
      (due === null ? title : `${title} · ${fillUs(US.due, { n: due })}`) +
      (activeFocus
        ? ` · ${fillUs(US.focusActive, {
            focus: describeFocus(activeFocus, Date.now(), {
              off: "",
              untilCleared: US.focusUntilCleared,
              minsLeft: US.focusMinsLeft,
              hoursLeft: US.focusHoursLeft,
            }),
          })}`
        : "");
    Object.assign(badge.style, {
      marginLeft: "8px",
      fontSize: "12px",
      fontWeight: "400",
      color: "var(--lk-muted)",
      whiteSpace: "nowrap",
    });
    titleSpan.appendChild(badge);
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×";
    closeBtn.setAttribute(
      "style",
      `${btn("transparent")};color:var(--lk-muted);font-size:20px;padding:0 6px;line-height:1`,
    );
    closeBtn.addEventListener("click", closeDialog);
    header.appendChild(titleSpan);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    // Body
    if (phase === "adding") {
      const styleEl = document.createElement("style");
      styleEl.textContent =
        "@keyframes lk-spin{to{transform:rotate(360deg)}}" +
        ".lk-spinner{display:inline-block;width:20px;height:20px;" +
        "border:3px solid #555;border-top-color:#7eb8f7;border-radius:50%;" +
        "animation:lk-spin 0.8s linear infinite;vertical-align:middle;margin-right:8px}";
      dialog.appendChild(styleEl);

      const wrap = document.createElement("div");
      Object.assign(wrap.style, { display: "flex", flexDirection: "column", gap: "10px" });
      const spinRow = document.createElement("div");
      Object.assign(spinRow.style, { fontSize: "15px", fontWeight: "600" });
      const spinner = document.createElement("span");
      spinner.className = "lk-spinner";
      spinRow.appendChild(spinner);
      spinRow.appendChild(document.createTextNode(US.adding));
      const urlDiv = document.createElement("div");
      Object.assign(urlDiv.style, {
        color: "var(--lk-muted)",
        fontSize: "12px",
        wordBreak: "break-all",
      });
      urlDiv.textContent = normalizeUrl(location.href);
      wrap.appendChild(spinRow);
      wrap.appendChild(urlDiv);
      dialog.appendChild(wrap);
    } else if (phase === "error") {
      const errDiv = document.createElement("div");
      errDiv.style.color = "var(--lk-error)";
      // One plain line; the status, endpoint and error id stay in "Copy error details".
      errDiv.textContent = friendlyError(error, US);
      dialog.appendChild(errDiv);

      const btnRow = document.createElement("div");
      Object.assign(btnRow.style, {
        display: "flex",
        gap: "8px",
        marginTop: "10px",
        flexWrap: "wrap",
      });

      const loginBtn = document.createElement("button");
      loginBtn.setAttribute("style", btn("#2a5f8f"));
      loginBtn.textContent = US.signIn;
      loginBtn.addEventListener("click", () => window.open(ORIGIN, "_blank"));
      btnRow.appendChild(loginBtn);

      const copyBtn = document.createElement("button");
      copyBtn.setAttribute("style", btn("#444"));
      copyBtn.textContent = US.copyError;
      copyBtn.addEventListener("click", () => {
        const parts = [
          `Error: ${error}`,
          `Page: ${location.href}`,
          `Origin: ${ORIGIN}`,
          `Version: ${CURRENT_VERSION}`,
        ];
        if (state.errorDetails) parts.push(`\nResponse:\n${state.errorDetails}`);
        const text = parts.join("\n");
        navigator.clipboard?.writeText(text).catch(() => {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.cssText = "position:fixed;opacity:0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        });
        copyBtn.textContent = US.copied;
        setTimeout(() => {
          copyBtn.textContent = US.copyError;
        }, 2000);
      });
      btnRow.appendChild(copyBtn);
      dialog.appendChild(btnRow);
    } else if (phase === "reviewing") {
      const titleDiv = document.createElement("div");
      Object.assign(titleDiv.style, {
        marginBottom: "12px",
        wordBreak: "break-all",
        fontSize: "13px",
        opacity: ".8",
      });
      const bold = document.createElement("b");
      bold.textContent = pageTitle() || location.href;
      titleDiv.appendChild(bold);
      dialog.appendChild(titleDiv);

      const btnRow = document.createElement("div");
      Object.assign(btnRow.style, {
        display: "flex",
        gap: "8px",
        flexWrap: "wrap",
        marginBottom: "8px",
      });
      for (const o of options) {
        const b = document.createElement("button");
        b.setAttribute("style", btn("#2a5f8f"));
        b.appendChild(
          document.createTextNode(
            [US.again, US.hard, US.good, US.easy][Number(o.rating) - 1] ?? o.label,
          ),
        );
        b.appendChild(document.createElement("br"));
        const small = document.createElement("small");
        Object.assign(small.style, { color: "rgba(255,255,255,0.9)", fontSize: "11px" });
        small.textContent = o.due;
        b.appendChild(small);
        b.setAttribute(CHOICE_ATTR, String(o.rating));
        b.addEventListener("click", () => rate(Number(o.rating)));
        btnRow.appendChild(b);
      }
      dialog.appendChild(btnRow);

      const deleteBtn = document.createElement("button");
      deleteBtn.setAttribute("style", btn("#7a2a2a"));
      deleteBtn.textContent = US.delete;
      deleteBtn.setAttribute(CHOICE_ATTR, "delete");
      deleteBtn.addEventListener("click", () => chooseDelete());
      dialog.appendChild(deleteBtn);

      const hints = document.createElement("div");
      Object.assign(hints.style, { marginTop: "14px", opacity: ".6", fontSize: "11px" });
      hints.textContent = US.hints;
      dialog.appendChild(hints);

      // Notes input
      const notesRow = document.createElement("div");
      Object.assign(notesRow.style, { marginTop: "10px", position: "relative" });

      const notesInput = document.createElement("input");
      notesInput.type = "text";
      notesInput.maxLength = 128;
      notesInput.placeholder = US.notes;
      notesInput.value = state.notes;
      notesInput.tabIndex = -1; // Don't auto-focus (preserve hotkeys)
      Object.assign(notesInput.style, {
        width: "100%",
        boxSizing: "border-box",
        background: "var(--lk-input-bg)",
        color: "var(--lk-input-fg)",
        border: "1px solid var(--lk-input-border)",
        borderRadius: "6px",
        padding: "6px 28px 6px 8px",
        fontSize: "12px",
        outline: "none",
      });

      const syncIndicator = document.createElement("span");
      Object.assign(syncIndicator.style, {
        position: "absolute",
        right: "8px",
        top: "50%",
        transform: "translateY(-50%)",
        fontSize: "13px",
        opacity: ".7",
        pointerEvents: "none",
      });
      syncIndicator.textContent = state.notesSynced ? "\u2713" : "\u22ef";

      let notesTimer = null;
      notesInput.addEventListener("input", () => {
        const val = notesInput.value.slice(0, 128);
        state.notes = val;
        state.notesSynced = false;
        syncIndicator.textContent = "\u22ef"; // ellipsis = pending
        clearTimeout(notesTimer);
        notesTimer = setTimeout(async () => {
          try {
            await saveNotes(state.noteId, val);
            state.notesSynced = true;
            syncIndicator.textContent = "\u2713"; // checkmark = synced
          } catch {
            syncIndicator.textContent = "\u2717"; // cross = error
          }
        }, 1000);
      });

      notesRow.appendChild(notesInput);
      notesRow.appendChild(syncIndicator);
      dialog.appendChild(notesRow);
    } else if (phase === "deleted") {
      // Soft deletion means the card is recoverable, so offer that rather than
      // leaving a dead end: the first build of this guard told people "You
      // deleted this card." and gave them no way to disagree.
      const msgDiv = document.createElement("div");
      Object.assign(msgDiv.style, { fontSize: "15px", marginBottom: "12px" });
      msgDiv.textContent = message;
      dialog.appendChild(msgDiv);

      const restoreBtn = document.createElement("button");
      restoreBtn.textContent = US.restore;
      restoreBtn.setAttribute("style", btn("#2d6a4f"));
      restoreBtn.setAttribute(CHOICE_ATTR, "restore");
      restoreBtn.addEventListener("click", () => {
        flashChoice("restore");
        void doRestore();
      });
      dialog.appendChild(restoreBtn);

      const hint = document.createElement("div");
      Object.assign(hint.style, {
        fontSize: "11px",
        color: "var(--lk-muted)",
        marginTop: "8px",
      });
      hint.textContent = US.restoreHint;
      dialog.appendChild(hint);
    } else if (phase === "reviewed") {
      const msgDiv = document.createElement("div");
      Object.assign(msgDiv.style, { color: "var(--lk-success)", fontSize: "15px" });
      msgDiv.textContent = message;
      dialog.appendChild(msgDiv);
    }

    // Sync status indicator (offline mode)
    if (offlineReady) {
      const indicator = document.createElement("div");
      Object.assign(indicator.style, {
        position: "absolute",
        top: "8px",
        right: "8px",
        fontSize: "11px",
        opacity: "0.6",
        display: "flex",
        alignItems: "center",
        gap: "4px",
      });
      const queue = queueStorage.getQueue();
      if (!navigator.onLine) indicator.textContent = `📴 ${US.offline}`;
      else if (syncInProgress) indicator.textContent = `🔄 ${US.syncing}`;
      else if (queue.length > 0) indicator.textContent = `⏳ ${queue.length}`;
      else indicator.textContent = "✓";
      dialog.appendChild(indicator);
    }
  }

  // ── Open / Close ───────────────────────────────────────────────────────────
  function openDialog() {
    if (dialog) return;
    dialog = mountDialog();
    state = { phase: "adding", noteId: null, options: null, error: null, message: null };
    prefetchedNextUrl = null;
    renderDialog();
    dialog.focus();
    keepFocusInDialog();

    const url = normalizeUrl(location.href);
    addNote(url, pageTitle())
      .then((note) => {
        state.noteId = note._id;
        state.notes = note.notes ?? "";
        state.notesSynced = true;
        // Prefetch next URL in background while user reviews this card
        getNextUrl()
          .then((data) => {
            prefetchedNextUrl = data.url;
            if (data.url) prefetchNextPage(data.url);
          })
          .catch(() => {});
        // Use options from add-card response if available (optimization)
        if (note.options) {
          return { options: note.options };
        }
        // Fallback for older API versions
        return getOptions(note._id);
      })
      .then((data) => {
        state.phase = "reviewing";
        state.options = data.options;
        renderDialog();
      })
      .catch((err) => {
        state.phase = "error";
        state.error = err.message;
        state.errorDetails = err.details ?? null;
        renderDialog();
      });
  }

  /**
   * Hold the keyboard while the dialog is open.
   *
   * Opening the dialog focuses it, but a page that manages its own focus takes
   * it straight back: calibre-web re-focuses its reader iframe on every
   * position change. Focus then sits in a frame, every review key is delivered
   * to that frame's document, and none of them reach us — measured, with the
   * dialog plainly on screen and `activeElement` back to `read-book-iframe-1`.
   * Pressing Hard did nothing, and neither did D.
   *
   * So take it back whenever it leaves. Only while the dialog is open, only
   * when the new focus is outside it, and capped — a page that insists on
   * focus should not be fought forever, and a tug-of-war would be worse than
   * the keys not working.
   */
  function keepFocusInDialog() {
    let grabs = 0;
    document.addEventListener(
      "focusin",
      (e) => {
        if (!dialog || grabs >= 10) return;
        // Focus inside our shadow root reports as the host element.
        if (e.target === dialog._shadowHost || dialog.contains(e.target)) return;
        grabs++;
        dialog.focus();
      },
      { signal },
    );
  }

  function closeDialog() {
    if (!dialog) return;
    dialog._backdrop?.remove();
    dialog._shadowHost?.remove();
    dialog.remove();
    dialog = null;
    state = { phase: "idle", noteId: null, options: null, error: null, message: null };

    // Clean up prefetch link when closing dialog
    if (prefetchLink) {
      prefetchLink.remove();
      prefetchLink = null;
    }
  }

  // ── Review actions ─────────────────────────────────────────────────────────
  async function doReview(rating) {
    if (state.phase !== "reviewing" || !state.noteId) return;
    try {
      const result = await submitReview(state.noteId, rating);
      // Always update from server (even null) to prevent stale value re-navigating to current card
      prefetchedNextUrl = result.nextUrl ?? null;
      if (result.nextUrl) prefetchNextPage(result.nextUrl);
      const opt = state.options.find((o) => Number(o.rating) === rating);
      await afterReview(fillUs(US.reviewed, { due: opt?.due ?? "?" }));
    } catch (err) {
      state.phase = "error";
      state.error = err.message;
      state.errorDetails = err.details ?? null;
      renderDialog();
    }
  }

  /**
   * Put a deleted card back.
   *
   * Clears the local tombstone, then tells the server explicitly — a plain add
   * is refused for a deleted url (that is what stops a page visit reviving
   * one), so the restore has to say what it is. Then reopen the dialog, which
   * now takes the ordinary path and fetches the real card.
   */
  async function doRestore() {
    const url = normalizeUrl(location.href);
    try {
      if (offlineReady) cardStorage.restoreCard(url);
      gmCacheInvalidate(noteKey(url));
      await restoreNote(url, pageTitle());
      closeDialog();
      setTimeout(openDialog, 0);
    } catch (err) {
      state.phase = "error";
      state.error = `Restore failed: ${err?.message ?? err}`;
      renderDialog();
    }
  }

  async function doDelete() {
    if (state.phase !== "reviewing" || !state.noteId) return;
    const url = normalizeUrl(location.href);
    try {
      // Delete from local cache first
      if (offlineReady) {
        try {
          cardStorage.deleteCard(url);
        } catch (e) {
          console.error("[Lianki] Local delete failed:", e);
        }
      }
      gmCacheInvalidate(noteKey(url));

      // Find next card from local cache before server call
      if (offlineReady) {
        try {
          const dueCards = cardStorage.getDueCards(2, location.origin, reviewOrder(), readFocus());
          const nextCard = dueCards.find((c) => c.url !== url);
          prefetchedNextUrl = nextCard?.url ?? null;
          if (prefetchedNextUrl) prefetchNextPage(prefetchedNextUrl);
        } catch (e) {
          prefetchedNextUrl = null;
        }
      }

      // Try server delete (may fail for local-only cards — that's OK)
      if (!state.noteId.startsWith("local:")) {
        try {
          const result = await deleteNote(state.noteId, url);
          // Server response overrides local prefetch if available
          if (result.nextUrl) {
            prefetchedNextUrl = result.nextUrl;
            prefetchNextPage(result.nextUrl);
          }
        } catch (err) {
          console.error("[Lianki] Server delete failed:", err);
          // Continue — local delete already succeeded
        }
      } else if (offlineReady) {
        // Queue delete for background sync
        queueStorage.addToQueue("delete", { url, noteId: state.noteId }, newHLC(deviceId));
      }

      await afterReview(US.deleted);
    } catch (err) {
      state.phase = "error";
      state.error = err.message;
      state.errorDetails = err.details ?? null;
      renderDialog();
    }
  }

  /**
   * Is this card's page actually reachable?
   *
   * A page whose host no longer answers cannot be reviewed away, because no
   * content script runs on the browser's network-error page — there is nothing
   * for the userscript to attach to. The card therefore stays due forever and is
   * served again and again. So the check has to happen HERE, on a page that is
   * still alive, before navigating away.
   *
   * The question goes to the server rather than out through GM_xmlhttpRequest.
   * Managers gate cross-origin requests on `@connect`, a refusal is reported
   * exactly like a dead server, and `@connect` is frozen at install time — so
   * the browser-side version declared every host dead on installs granting only
   * lianki.com, and no bundle update could fix it. lianki.com is the one origin
   * every install can already reach, so routing through it works under any
   * `@connect` list and in the extension alike. See lib/probe.ts.
   *
   * Anything uncertain resolves reachable. A wrong "dead" verdict silently drops
   * a card the user wanted, which is worse than the trap it guards against.
   */
  async function probeUrl(url, timeoutMs = 8000) {
    try {
      const r = await api(`/api/fsrs/probe?url=${encodeURIComponent(url)}`, {
        timeout: timeoutMs,
      });
      return {
        ok: r?.reachable !== false,
        finalUrl: r?.finalUrl,
        status: r?.status,
        reason: r?.reason,
      };
    } catch {
      // Offline, signed out, rate limited, endpoint not deployed yet — none of
      // these say anything about the card's host, so none of them skip a card.
      return { ok: true, reason: "unknown" };
    }
  }

  /** Remember that a url did not answer, so /data can surface it later. */
  function markUnreachable(url) {
    try {
      const rec = cardStorage?.getCard?.(url);
      if (!rec?.note) return;
      const note = { ...rec.note, unreachableAt: Date.now() };
      cardStorage.setCard(url, note, rec.hlc, rec.dirty ?? false);
    } catch {}
  }

  async function afterReview(doneMessage) {
    state.phase = "reviewed";

    // Use prefetched URL if already ready — redirect is instant, no spinner
    let nextUrl = prefetchedNextUrl;
    let nextTitle = null;
    prefetchedNextUrl = null;

    if (!nextUrl) {
      state.message = US.loadingNext;
      renderDialog();
      const data = await getNextUrl().catch(() => ({ url: null, title: null }));
      nextUrl = data.url;
      nextTitle = data.title;
      if (nextUrl) {
        prefetchNextPage(nextUrl);
        state.message = fillUs(US.opening, {
          title: (nextTitle && cleanedTitle(nextTitle, nextUrl)) || nextUrl,
        });
        renderDialog();
      }
    }

    if (nextUrl && /^https?:\/\//.test(nextUrl)) {
      // Do not send the user to a page that cannot answer — they would land on
      // a browser error page where no userscript runs, with no way to review or
      // delete the card that sent them there.
      const probe = await probeUrl(nextUrl);
      if (probe.ok && probe.finalUrl && probe.finalUrl !== nextUrl) {
        console.log("[Lianki] Next card likely redirects:", nextUrl, "->", probe.finalUrl);
      }
      if (!probe.ok) {
        console.warn("[Lianki] Next card is unreachable, skipping:", nextUrl);
        markUnreachable(nextUrl);
        state.message = fillUs(US.skipped, { url: nextUrl });
        renderDialog();
        prefetchedNextUrl = null;
        const again = await getNextUrl().catch(() => ({ url: null }));
        if (again.url && again.url !== nextUrl) {
          GM_setValue("lk:nav_intended", JSON.stringify({ url: again.url, ts: Date.now() }));
          location.href = again.url;
          return;
        }
        state.message = US.skippedNone;
        renderDialog();
        setTimeout(closeDialog, 3000);
        return;
      }

      // Normal navigation to next card (backend already filtered hijacking domains)
      console.log("[Lianki] Storing intended URL:", nextUrl);
      GM_setValue("lk:nav_intended", JSON.stringify({ url: nextUrl, ts: Date.now() }));

      // A next card that differs only in the fragment is the SAME document, so
      // assigning location.href navigates without ever loading a page: the
      // script does not re-run, and the dialog sits there showing the card you
      // just reviewed. It looks exactly like the review did nothing.
      //
      // Observed in a calibre-web reader, where every position in a book is one
      // url with a different `#bookpos=epubcfi(…)`. Reloading would work but
      // would throw away the reader's state, and the app moves to the new
      // position on the hash change by itself — so re-arm the dialog in place
      // instead, which is what a page load would have done.
      const sameDocument = stripFragment(nextUrl) === stripFragment(location.href);
      location.href = nextUrl;
      if (sameDocument) {
        closeDialog();
        // A tick, so the page has reacted to the hash before we read the url.
        setTimeout(openDialog, 0);
      }
    } else {
      // No more cards or invalid URL
      state.message = `${doneMessage} — All done!`;
      renderDialog();
      setTimeout(closeDialog, 2000);
    }
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────
  /**
   * Set or clear the review focus from the dialog.
   *
   * An inline input rather than `prompt()`: the dialog already owns the
   * keyboard here (see the frame relay), and a native prompt is blocked
   * outright in some embedded contexts.
   */
  function promptForFocus() {
    if (!dialog || dialog.querySelector("[data-lk-focus-input]")) return;
    const current = readFocus();

    const row = document.createElement("div");
    Object.assign(row.style, { display: "flex", gap: "6px", margin: "8px 0" });

    const input = document.createElement("input");
    input.setAttribute("data-lk-focus-input", "1");
    input.placeholder = US.focusPlaceholder;
    input.value = current?.query ?? "";
    Object.assign(input.style, {
      flex: "1",
      padding: "6px 8px",
      fontSize: "13px",
      borderRadius: "6px",
      border: "1px solid var(--lk-muted)",
      background: "rgba(0,0,0,0.25)",
      color: "inherit",
    });

    const apply = () => {
      const next = makeFocus(input.value);
      writeFocus(next);
      row.remove();
      // Re-render so the chip and the due count reflect the new filter.
      renderDialog();
    };

    input.addEventListener("keydown", (e) => {
      // Stop the dialog's own handler from treating these as ratings.
      e.stopPropagation();
      if (e.key === "Enter") apply();
      if (e.key === "Escape") row.remove();
    });

    const ok = document.createElement("button");
    ok.textContent = US.focusApply;
    ok.setAttribute("style", btn("#2a5f8f"));
    ok.addEventListener("click", apply);

    row.appendChild(input);
    row.appendChild(ok);
    // Below the header, above the ratings, so it reads as a filter on them.
    dialog.insertBefore(row, dialog.children[1] ?? null);
    input.focus();
    input.select();
  }

  const CHOICE_ATTR = "data-lk-choice";

  /**
   * Flash the button a choice came from, then hold it looking chosen.
   *
   * Rating by keyboard gave no visual feedback at all: the same keypress that
   * submitted a review left the four buttons identical, so there was no way to
   * tell which rating landed — or whether the key had registered.
   *
   * It settles into a held "selected" look rather than reverting, because the
   * dialog is waiting on the server at that point and "which one did I press?"
   * is exactly the question to answer while it waits.
   */
  function flashChoice(choice) {
    if (!dialog) return;
    const el = dialog.querySelector(`[${CHOICE_ATTR}="${choice}"]`);
    if (!el) return;
    el.setAttribute("aria-pressed", "true");
    Object.assign(el.style, {
      transition: "transform 90ms ease, box-shadow 140ms ease, filter 140ms ease",
      boxShadow: "0 0 0 3px rgba(255,255,255,0.9)",
      filter: "brightness(1.45)",
      transform: "scale(0.95)",
    });
    setTimeout(() => {
      // isConnected: the dialog may already have advanced to the next card.
      if (!el.isConnected) return;
      Object.assign(el.style, { transform: "scale(1)", filter: "brightness(1.15)" });
    }, 140);
  }

  /**
   * Every rating goes through here — keyboard (including keys relayed out of a
   * sandboxed frame), dialog clicks, anything added later. `doReview` itself
   * cannot carry the flash: it is reassigned to `doReviewOffline` once offline
   * storage is ready, so a flash inside either copy would miss the other path.
   */
  function rate(rating) {
    flashChoice(rating);
    return doReview(rating);
  }

  function chooseDelete() {
    flashChoice("delete");
    return doDelete();
  }

  const KEYS = {
    // Same directions as the pill swipe: ← Again, ↓ Hard, → Easy; ↑ is Good.
    Digit1: () => rate(1),
    KeyA: () => rate(1),
    KeyH: () => rate(1),
    Digit2: () => rate(2),
    KeyS: () => rate(2),
    KeyJ: () => rate(2),
    Digit3: () => rate(3),
    KeyW: () => rate(3),
    KeyK: () => rate(3),
    Digit4: () => rate(4),
    KeyD: () => rate(4),
    KeyL: () => rate(4),
    KeyF: () => promptForFocus(),
    KeyR: () => {
      if (state.phase !== "deleted") return undefined;
      flashChoice("restore");
      return doRestore();
    },
    Digit5: () => chooseDelete(),
    KeyT: () => chooseDelete(),
    KeyM: () => chooseDelete(),
    Escape: () => closeDialog(),
  };

  /**
   * What a key should do, given only its code and modifiers.
   *
   * Split out from the listener because the same decision has to be made for
   * keys that never reach this document at all — see the frame relay below.
   * Returns the action, or null if we do not claim the key.
   */
  function keyAction(k) {
    if (k.altKey && !k.ctrlKey && !k.metaKey && !k.shiftKey && k.code === "KeyF") {
      return () => (dialog ? closeDialog() : openDialog());
    }
    if (!dialog || state.phase !== "reviewing") return null;
    if (k.altKey || k.ctrlKey || k.metaKey || k.shiftKey) return null;
    return KEYS[k.code] ?? null;
  }

  /**
   * The text field a key is typed into, if any. The panel lives in a shadow
   * root, so at the document `e.target` is only its host: the real element is
   * the first entry of the composed path.
   */
  function typingField(e) {
    const el = (e.composedPath?.()[0] ?? e.target) || null;
    if (!el || el.nodeType !== 1) return null;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable
      ? el
      : null;
  }

  document.addEventListener(
    "keydown",
    (e) => {
      // Typing belongs to the field. This listener captures, so it runs before
      // the field's own: without this, an "a" typed into the focus box (or the
      // notes) rated the card. Alt+F still toggles the panel; Escape still
      // closes it, except in the focus box, which uses Escape to cancel itself.
      const field = typingField(e);
      if (field) {
        const toggle = e.altKey && e.code === "KeyF";
        const close = e.code === "Escape" && !field.hasAttribute("data-lk-focus-input");
        if (!toggle && !close) return;
      }
      const action = keyAction(e);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      action();
    },
    { capture: true, signal },
  );

  // Keys pressed inside a frame, relayed out to us.
  window.addEventListener(
    "message",
    (e) => {
      if (e.data?.type !== KEY_RELAY || e.data.code === "__alive") return;
      if (e.data.nonce !== RELAY_NONCE && !isChildFrame(e.source)) return;
      keyAction(e.data)?.();
    },
    { signal },
  );

  // The extension hands relayed keys straight to us: it learns them from a
  // content script in the frame and routes them through its own background
  // worker, so the browser itself vouches for where they came from. Nothing to
  // verify here, unlike the postMessage path above.
  globalThis.__liankiRelayKey = (k) => keyAction(k)?.();

  installSrcdocRelays();

  // ── Media Keys ─────────────────────────────────────────────────────────────
  // Support hardware media keys (headphones, keyboards, etc.)
  // nexttrack = faster (1.2x), previoustrack = slower + rewind (-3s, 0.7x)
  (() => {
    let vcid = null;
    document.addEventListener("visibilitychange", trackHandler, { signal });
    function trackHandler() {
      const cb = () => {
        if (!navigator.mediaSession) return;
        navigator.mediaSession.setActionHandler("nexttrack", () => {
          pardon(0, 1.2); // Faster
        });
        navigator.mediaSession.setActionHandler("previoustrack", () => {
          pardon(-1.5, 0.9); // Rewind 1.5s and slightly slower
        });
      };
      if (document.visibilityState === "hidden") {
        vcid = void clearInterval(vcid);
      } else {
        cb();
        vcid ??= setInterval(cb, 1000);
      }
    }
    trackHandler();
  })();

  // ── Mount ──────────────────────────────────────────────────────────────────
  // Load preferences (async, non-blocking)
  loadPreferences();

  fab = createUI();

  // ── Redirect detection ─────────────────────────────────────────────────────
  // If Lianki navigated to a URL but the site auto-redirected to a different
  // one, update the card's stored URL to match the actual final location, then
  // auto-open the review dialog so the session continues uninterrupted.
  // Also handles pushState/replaceState URL changes.

  /**
   * Move a locally cached card from one url to another, following a redirect
   * the server has already recorded.
   *
   * The old key becomes a tombstone rather than simply vanishing, so a stale
   * copy arriving from elsewhere cannot resurrect it (see
   * docs/sync-merge-rules.md). If the destination already holds a card, the
   * newer HLC wins — the redirect may have been noticed after the new url was
   * already being reviewed, which is exactly how the duplicate pair arises.
   */
  function renameLocalCard(oldUrl, newUrl) {
    if (!oldUrl || !newUrl || oldUrl === newUrl) return;
    try {
      // checkRedirect runs on page load, before initOfflineStorage() assigns
      // cardStorage. GMCardStorage keeps no state of its own — it reads and
      // writes GM storage directly — so one can be made on demand rather than
      // skipping the rename on the very page load that detected the redirect.
      const cs = cardStorage ?? new GMCardStorage();
      const from = cs.getCard(oldUrl);
      if (!from) return;
      const to = cs.getCard(newUrl);
      const keepExisting = to && compareHLC(to.hlc, from.hlc) >= 0;
      if (!keepExisting) {
        const note = { ...from.note, url: newUrl };
        cardStorage.setCard(newUrl, note, from.hlc, from.dirty ?? false);
      }
      cardStorage.deleteCard(oldUrl);
      console.log(`[Lianki] Local card moved: ${oldUrl} -> ${newUrl}`);
    } catch (err) {
      console.error("[Lianki] Failed to move local card:", oldUrl, err);
    }
  }

  async function checkRedirect() {
    try {
      const raw = GM_getValue("lk:nav_intended", "");
      if (!raw) return;
      const { url: intendedUrl, ts } = JSON.parse(raw);
      if (Date.now() - ts > 30_000) return; // 30 s TTL — stale, ignore
      const actualUrl = location.href;
      if (normalizeUrl(actualUrl) === normalizeUrl(intendedUrl)) {
        GM_setValue("lk:nav_intended", ""); // no redirect, clear it
        return;
      }

      console.log("[Lianki] Redirect detected:", intendedUrl, "→", actualUrl);

      // Ask user if they want to update the card URL
      const confirmed = confirm(fillUs(US.redirectConfirm, { from: intendedUrl, to: actualUrl }));

      if (!confirmed) {
        console.log("[Lianki] User declined URL update");
        GM_setValue("lk:nav_intended", ""); // user declined, clear it
        return;
      }

      const result = await api("/api/fsrs/update-url", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ oldUrl: intendedUrl, newUrl: actualUrl }),
      });
      console.log("[Lianki] Card URL updated:", result);
      // Rename the LOCAL copy too, not just the server's.
      //
      // This used to update only the server, leaving GM storage holding the old
      // url with its whole review history and its old due date. That card then
      // came due forever and could not be got rid of: the site had renamed its
      // copy, so nothing there matched the url the userscript kept serving, and
      // deleting the new url did nothing to the old one. Observed in the wild as
      // a card that "reappears again and again" — snomiao.com/ redirecting to
      // snomiao.com/ja left a local snomiao.com/ card six months overdue.
      renameLocalCard(intendedUrl, actualUrl);
      GM_setValue("lk:nav_intended", ""); // only clear after success
      openDialog();
    } catch (err) {
      console.error("[Lianki] Failed to update card URL:", err);
      // Don't clear GM_setValue - retry on next page load
    }
  }

  // Check on page load
  checkRedirect();

  // Monitor URL changes for SPA redirects
  if ("navigation" in window) {
    // Modern Navigation API (Chrome 102+, Edge 102+)
    navigation.addEventListener("navigatesuccess", () => checkRedirect(), { signal });
  } else {
    // Fallback: wrap history methods for older browsers
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    history.pushState = function (...args) {
      originalPushState.apply(this, args);
      setTimeout(checkRedirect, 100);
    };

    history.replaceState = function (...args) {
      originalReplaceState.apply(this, args);
      setTimeout(checkRedirect, 100);
    };

    // Also listen to popstate (back/forward buttons)
    window.addEventListener("popstate", () => setTimeout(checkRedirect, 100), { signal });
  }

  // ── Video Speed Control (Pardon) ───────────────────────────────────────────
  // Press , or v (slower) / . or b (faster) to adjust video speed. Speed adjustments are
  // remembered as "difficulty markers" and auto-applied during playback.

  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const renderTime = (t) =>
    [(t / 3600) | 0, ((t / 60) | 0) % 60, (t % 60) | 0]
      .map((e) => e.toString().padStart(2, "0"))
      .join(":");
  const renderSpeed = (s) => "x" + s.toFixed(2);

  function centerTooltip(textContent) {
    const el = document.createElement("div");
    el.textContent = textContent;
    el.style.cssText =
      "position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); " +
      "background: #0008; color: white; padding: 0.5rem; border-radius: 1rem; " +
      "z-index: 2147483647; pointer-events: none;";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 500);
  }

  // Speed map: WeakMap<videoElement, Map<timestamp, speed>>
  const videoSpeedMaps = new WeakMap();

  // GM_setValue cache helpers for persistent storage
  const markerCacheKey = (url) => `lk:markers:${normalizeUrl(url)}`;

  function loadLocalMarkers(url) {
    try {
      const raw = GM_getValue(markerCacheKey(url), "");
      if (!raw) return { markers: {}, lastSync: 0, dirty: false };
      return JSON.parse(raw);
    } catch {
      return { markers: {}, lastSync: 0, dirty: false };
    }
  }

  function saveLocalMarkers(url, markers, dirty = true) {
    const cache = {
      markers,
      lastSync: dirty ? loadLocalMarkers(url).lastSync : Date.now(),
      dirty,
    };
    GM_setValue(markerCacheKey(url), JSON.stringify(cache));
  }

  async function pardon(dt = 0, speedMultiplier = 1, wait = 0) {
    const vs = $$("video,audio");
    const v = vs.filter((e) => !e.paused)[0];
    if (!v) return vs[0]?.click();

    // Helper to merge nearby markers (within 2 seconds)
    const mergeNearbyMarkers = (time) => {
      if (speedMultiplier === 1) return; // Only merge when speed is being adjusted
      if (!videoSpeedMaps.has(v)) videoSpeedMaps.set(v, new Map());
      const speedMap = videoSpeedMaps.get(v);
      const MERGE_THRESHOLD = 2.0; // seconds
      for (const [existingTime] of speedMap) {
        if (Math.abs(time - existingTime) < MERGE_THRESHOLD) {
          speedMap.delete(existingTime);
          console.log(`[Lianki] Merged marker: ${renderTime(existingTime)} @ ${renderTime(time)}`);
        }
      }
    };

    // Merge at original position BEFORE time adjustment
    mergeNearbyMarkers(v.currentTime);

    if (dt !== 0) v.currentTime += dt;

    // Merge at destination position AFTER time adjustment
    mergeNearbyMarkers(v.currentTime);

    if (speedMultiplier !== 1) {
      v.playbackRate *= speedMultiplier;

      // Speed map already initialized by mergeNearbyMarkers
      const speedMap = videoSpeedMaps.get(v);

      // Add new marker at final position
      speedMap.set(v.currentTime, v.playbackRate);
      console.log(
        `[Lianki] Speed marker: ${renderTime(v.currentTime)} → ${renderSpeed(v.playbackRate)}`,
      );

      // Save to local cache (GM_setValue)
      const url = normalizeUrl(location.href);
      const markers = Object.fromEntries(speedMap);
      saveLocalMarkers(url, markers, true); // dirty = true
    }

    centerTooltip(
      (dt < 0 ? "<-" : "->") + " " + renderTime(v.currentTime) + " " + renderSpeed(v.playbackRate),
    );

    if (wait) await sleep(wait);
    return true;
  }

  // Keyboard shortcuts for video speed control
  window.addEventListener(
    "keydown",
    async (e) => {
      // Skip if Lianki dialog is open or in input fields
      if (dialog) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (document?.activeElement?.isContentEditable) return;
      if (["INPUT", "TEXTAREA"].includes(document?.activeElement?.tagName)) return;

      if (e.code === "Comma" || e.code === "KeyV") {
        if (await pardon(-3, 0.7)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
      if (e.code === "Period" || e.code === "KeyB") {
        if (await pardon(0, 1.2)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    },
    { capture: true },
  );

  // Auto-adjust speed at marked timestamps
  function setupVideoSpeedTracking(video) {
    const url = normalizeUrl(location.href);

    // Load markers from DB → GM_setValue → WeakMap
    (async () => {
      try {
        const local = loadLocalMarkers(url);

        // Always fetch from DB for cross-device sync
        const { markers } = await api(`/api/fsrs/speed-markers?url=${encodeURIComponent(url)}`);

        // Merge: server wins for conflicts, use latest
        const merged = { ...local.markers, ...markers };

        // Save to local cache
        saveLocalMarkers(url, merged, false); // not dirty, just synced

        // Load into WeakMap for this video
        if (!videoSpeedMaps.has(video)) videoSpeedMaps.set(video, new Map());
        const speedMap = videoSpeedMaps.get(video);
        for (const [timestamp, speed] of Object.entries(merged)) {
          speedMap.set(parseFloat(timestamp), speed);
        }

        console.log(`[Lianki] Loaded ${Object.keys(merged).length} speed markers for ${url}`);
      } catch (err) {
        if (isAuthError(err))
          warnOnce(
            "auth:markers",
            "[Lianki] Not signed in — speed markers stay local only.",
            err.message,
          );
        else console.error(`[Lianki] Failed to load speed markers for ${url}:`, err);
        // Fall back to local cache
        const local = loadLocalMarkers(url);
        if (!videoSpeedMaps.has(video)) videoSpeedMaps.set(video, new Map());
        const speedMap = videoSpeedMaps.get(video);
        for (const [timestamp, speed] of Object.entries(local.markers)) {
          speedMap.set(parseFloat(timestamp), speed);
        }
      }
    })();

    let lastCheckedTime = 0;

    video.addEventListener("timeupdate", () => {
      const speedMap = videoSpeedMaps.get(video);
      if (!speedMap || speedMap.size === 0) return;

      const currentTime = video.currentTime;
      const threshold = 0.5; // 500ms window

      // Only check if we've moved significantly (avoid spam)
      if (Math.abs(currentTime - lastCheckedTime) < 0.3) return;
      lastCheckedTime = currentTime;

      // Find nearest marker
      for (const [markedTime, targetSpeed] of speedMap) {
        if (Math.abs(currentTime - markedTime) < threshold) {
          if (Math.abs(video.playbackRate - targetSpeed) > 0.01) {
            video.playbackRate = targetSpeed;
            centerTooltip(`Auto-speed: ${renderSpeed(targetSpeed)} @ ${renderTime(markedTime)}`);
            console.log(
              `[Lianki] Auto-adjusted to ${renderSpeed(targetSpeed)} at ${renderTime(currentTime)}`,
            );
          }
          break; // Only apply one marker per check
        }
      }
    });
  }

  // ── Watch time ─────────────────────────────────────────────────────────────
  // Accumulates *active* language-input time per video, keyed by normalized URL —
  // so a rewatch adds to the same total and every device folds into one number.
  //
  // Two clocks, both kept. `wall` is real seconds out of your life; `media` is
  // seconds of content. At 1.5× an hour of content costs 40 minutes of wall, and
  // this same script ships speed markers, so its users genuinely diverge —
  // reporting a single number would be a lie in one direction or the other.

  const WATCH_TICK_MAX_S = 2; // a longer gap means a stall/sleep, not watching
  const WATCH_SESSION_GAP_MS = 30 * 60_000;
  const WATCH_MIN_SYNC_S = 60; // don't create a server row for an incidental play
  const WATCH_SYNC_MS = 30_000;
  const WATCH_SAVE_MS = 5_000; // local persist throttle (timeupdate fires ~4×/s)
  const WATCH_REQUIRE_AUDIBLE = true; // muted playback is not language input
  // Only count while the tab is on screen. Errs toward under-counting: it drops
  // deliberate background listening, but it also refuses to bank hours while a
  // tab sits buried behind your actual work. Flip to false to count audio-only.
  const WATCH_REQUIRE_VISIBLE = true;
  const WATCH_DIRTY_KEY = "lk:watch-dirty";
  const WATCH_INDEX_KEY = "lk:watch-index";
  const WATCH_MAX_CACHED = 500; // GM storage has no key enumeration — track our own

  const watchDeviceId = getOrCreateDeviceId();
  const watchCacheKey = (url) => `lk:watch:${normalizeUrl(url)}`;
  const isYouTube = () => /(^|\.)youtube\.com$/.test(location.hostname);

  function loadLocalWatch(url) {
    try {
      const raw = GM_getValue(watchCacheKey(url), "");
      if (!raw) return { stats: emptyWatchStats(), dirty: false };
      const c = JSON.parse(raw);
      return { stats: sanitizeWatchStats(c.stats), dirty: !!c.dirty };
    } catch {
      return { stats: emptyWatchStats(), dirty: false };
    }
  }

  const saveLocalWatch = (url, stats, dirty) =>
    GM_setValue(watchCacheKey(url), JSON.stringify({ stats, dirty, savedAt: Date.now() }));

  // The tab that accumulated the time is exactly the tab that gets closed, so an
  // unsynced URL is parked in a list and retried from whatever page loads next.
  const watchDirtyList = () => {
    try {
      const list = JSON.parse(GM_getValue(WATCH_DIRTY_KEY, "[]"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const watchDirtyAdd = (url) =>
    GM_setValue(
      WATCH_DIRTY_KEY,
      JSON.stringify([...watchDirtyList().filter((u) => u !== url), url].slice(-200)),
    );
  const watchDirtyDrop = (url) =>
    GM_setValue(WATCH_DIRTY_KEY, JSON.stringify(watchDirtyList().filter((u) => u !== url)));

  /**
   * LRU over the per-URL caches. Without it every video ever played leaves a
   * key behind and GM storage grows without bound; with no way to enumerate
   * keys, the list has to be kept by hand (same shape as `lk:card-index`).
   * Only synced entries are evicted — unsynced time is never thrown away.
   */
  function watchIndexTouch(url) {
    let list = [];
    try {
      const parsed = JSON.parse(GM_getValue(WATCH_INDEX_KEY, "[]"));
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      /* corrupt index — rebuild from this url onward */
    }
    const next = [...list.filter((u) => u !== url), url];
    for (const stale of next.splice(0, Math.max(0, next.length - WATCH_MAX_CACHED))) {
      if (loadLocalWatch(stale).dirty) next.unshift(stale);
      else GM_deleteValue(watchCacheKey(stale));
    }
    GM_setValue(WATCH_INDEX_KEY, JSON.stringify(next));
  }

  // Audio language. Detection is deliberately conservative: YouTube's <html lang>
  // is the *interface* locale, so trusting it would label every Japanese video
  // "en". What is reliable is a per-channel override (most immersion comes from a
  // handful of channels) and, on ordinary sites, the page's own lang attribute.
  // Server-side enrichment from the YouTube Data API is the follow-up.
  function watchLangFor() {
    let overrides = {};
    try {
      overrides = JSON.parse(GM_getValue("lk:watch-lang", "{}")) || {};
    } catch {
      /* corrupt override map — fall through to auto-detection */
    }
    if (isYouTube()) {
      const href = document
        .querySelector('ytd-channel-name a[href^="/@"], a.yt-simple-endpoint[href^="/@"]')
        ?.getAttribute("href");
      return (href && overrides[`youtube${href}`]) || undefined;
    }
    const lang = document.documentElement.lang?.trim();
    return overrides[location.hostname] || (lang && lang.length <= 32 ? lang : undefined);
  }

  // Set once the server proves it has no /api/fsrs/watch route; stops a 30 s
  // retry loop against a deployment that predates the feature.
  let watchSyncUnavailable = false;
  // Set on a 401/403: signed out (or the token lost its scope). Each retry is a
  // request the Worker has to authenticate and refuse, and a signed-out tab
  // repeated it every 30 s forever. Stand down until the next page load — there
  // is no in-page sign-in signal to listen for. Nothing is dropped: the time is
  // already persisted as dirty, and the next page load drains it once the user
  // has signed in (a single transient 401 costs one page load of delay, no data).
  let watchSyncSignedOut = false;
  const isWatchAuthRefusal = (err) => err?.status === 401 || err?.status === 403;
  let watchAcc = null;
  let watchSavedAt = 0;

  /** Live counters + every other device's stored numbers, as one WatchStats. */
  const watchSnapshot = (acc) =>
    mergeWatchStats(acc.base, {
      v: 1,
      by: {
        [watchDeviceId]: {
          wall: Math.round(acc.wall),
          media: Math.round(acc.media),
          sessions: acc.sessions,
          days: acc.days,
          cov: acc.cov.length ? encodeCoverage(acc.cov) : undefined,
          dur: acc.dur,
          lang: acc.lang,
          first: acc.first,
          last: acc.last,
        },
      },
    });

  function persistWatch(acc, force) {
    if (!acc) return;
    const now = Date.now();
    if (!force && now - watchSavedAt < WATCH_SAVE_MS) return;
    watchSavedAt = now;
    // Re-read the title here rather than at accumulator creation: YouTube swaps
    // the URL before it swaps document.title, so capturing it up front would
    // label a video with the name of the one before it.
    acc.title = pageTitle() || acc.title;
    saveLocalWatch(acc.url, watchSnapshot(acc), acc.dirty);
    if (acc.dirty) watchDirtyAdd(acc.url);
    // Once per accumulator, not per save: the index walk is O(WATCH_MAX_CACHED)
    // and the LRU position only needs updating when a url is first written.
    if (!acc.indexed) {
      acc.indexed = true;
      watchIndexTouch(acc.url);
    }
  }

  async function flushWatch(acc = watchAcc) {
    if (watchSyncUnavailable || watchSyncSignedOut || !acc?.dirty) return;
    persistWatch(acc, true);
    if (acc.wall < WATCH_MIN_SYNC_S) return; // too incidental to be worth a row
    const stats = watchSnapshot(acc);
    try {
      await api("/api/fsrs/watch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: acc.url, title: acc.title, stats }),
      });
      acc.dirty = false;
      acc.base = stats;
      saveLocalWatch(acc.url, stats, false);
      watchDirtyDrop(acc.url);
    } catch (err) {
      // /api/fsrs/watch is newer than some deployments. A server without it
      // errors on every 30 s tick forever, which is noise the user cannot act
      // on — so stand down for this session and keep accumulating locally. The
      // data is not lost: it stays dirty on disk and syncs once the server has
      // the route.
      if (/HTTP (404|405|500|501|502)/.test(String(err?.message))) {
        watchSyncUnavailable = true;
        console.warn(
          `[Lianki] Watch sync disabled — ${ORIGIN}/api/fsrs/watch unavailable (${err.message}). ` +
            `Time is still being recorded locally.`,
        );
        return;
      }
      if (isWatchAuthRefusal(err)) watchSyncSignedOut = true;
      // Stay dirty; the 30 s loop (unless signed out) and the next page load retry.
      logFail("watch", `watch-time sync for ${acc.url}`, err);
    }
  }

  /** Retry URLs whose tab closed before they synced. A few per tick, oldest first. */
  async function flushPendingWatch(max = 3) {
    if (watchSyncUnavailable || watchSyncSignedOut) return;
    for (const url of watchDirtyList()
      .filter((u) => u !== watchAcc?.url)
      .slice(0, max)) {
      const { stats, dirty } = loadLocalWatch(url);
      if (!dirty) {
        watchDirtyDrop(url);
        continue;
      }
      try {
        await api("/api/fsrs/watch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url, stats }),
        });
        saveLocalWatch(url, stats, false);
        watchDirtyDrop(url);
      } catch (err) {
        if (isWatchAuthRefusal(err)) watchSyncSignedOut = true;
        return; // offline or signed out — leave the rest queued
      }
    }
  }

  /**
   * Fold the server's copy back in. Needed when this device's local cache was
   * evicted but its device id survived: the counters merge by max, so without a
   * reseed the device would silently re-accumulate from zero.
   */
  async function seedWatchFromServer(acc) {
    try {
      const { stats } = await api(`/api/fsrs/watch?url=${encodeURIComponent(acc.url)}`);
      const merged = mergeWatchStats(sanitizeWatchStats(stats), watchSnapshot(acc));
      if (acc !== watchAcc || acc.url !== watchAcc.url) return;
      const mine = merged.by[watchDeviceId] ?? {};
      acc.base = merged;
      acc.wall = Math.max(acc.wall, mine.wall ?? 0);
      acc.media = Math.max(acc.media, mine.media ?? 0);
      acc.sessions = Math.max(acc.sessions, mine.sessions ?? 0);
      // Per-key max, not a spread: a spread would let a freshly-reset local day
      // overwrite the larger figure the server already holds for that day.
      for (const [day, secs] of Object.entries(mine.days ?? {}))
        acc.days[day] = Math.max(acc.days[day] ?? 0, secs);
      acc.cov = decodeCoverage(mine.cov);
      acc.first ??= mine.first;
    } catch {
      // Offline or logged out — keep accumulating locally, sync catches up later.
    }
  }

  /** The accumulator for the current URL, rolling over on SPA navigation. */
  function watchAccFor() {
    const url = normalizeUrl(location.href);
    if (watchAcc?.url === url) return watchAcc;
    if (watchAcc) void flushWatch(watchAcc);
    const { stats, dirty } = loadLocalWatch(url);
    const mine = stats.by[watchDeviceId] ?? {};
    watchAcc = {
      url,
      base: stats,
      title: pageTitle(),
      wall: mine.wall ?? 0,
      media: mine.media ?? 0,
      sessions: mine.sessions ?? 0,
      days: { ...mine.days },
      cov: decodeCoverage(mine.cov),
      dur: mine.dur,
      lang: mine.lang,
      first: mine.first,
      last: mine.last,
      tick: 0, // wall-clock anchor; 0 means "not currently accumulating"
      mediaAt: 0,
      activeAt: 0,
      langAt: 0,
      dirty,
      seeded: false,
      indexed: false,
    };
    return watchAcc;
  }

  const isWatchActive = (v) =>
    watchTrackingOn() &&
    !v.paused &&
    !v.ended &&
    v.readyState >= 3 &&
    v.playbackRate > 0 &&
    (!WATCH_REQUIRE_VISIBLE || document.visibilityState === "visible") &&
    (!WATCH_REQUIRE_AUDIBLE || (!v.muted && v.volume > 0)) &&
    // YouTube plays ads through the same element; that time isn't input.
    !(isYouTube() && document.querySelector(".ad-showing"));

  function watchTick(video) {
    const acc = watchAccFor();
    const now = Date.now();

    if (!isWatchActive(video)) {
      acc.tick = 0;
      return;
    }

    if (Number.isFinite(video.duration) && video.duration > 0) {
      acc.dur = video.duration;
      const buckets = coverageBuckets(acc.dur);
      if (buckets && acc.cov.length * 8 < buckets) {
        const grown = newCoverage(buckets);
        grown.set(acc.cov);
        acc.cov = grown;
      }
    }
    if (acc.lang == null && now - acc.langAt > 5_000) {
      acc.langAt = now;
      acc.lang = watchLangFor();
    }

    if (!acc.tick) {
      // Start of an active stretch — anchor only, count nothing yet.
      if (!acc.activeAt || now - acc.activeAt > WATCH_SESSION_GAP_MS) acc.sessions++;
      acc.tick = now;
      acc.activeAt = now;
      acc.mediaAt = video.currentTime;
      acc.first ??= new Date(now).toISOString();
      return;
    }

    const dtWall = (now - acc.tick) / 1000;
    acc.tick = now;
    acc.activeAt = now;
    if (dtWall <= 0 || dtWall > WATCH_TICK_MAX_S) {
      // Throttled tab, jank, or a sleeping laptop. Re-anchor without counting —
      // under-reporting by a couple of seconds beats inventing hours.
      acc.mediaAt = video.currentTime;
      return;
    }

    // Reject seeks: real playback can't advance the media clock faster than
    // dtWall × rate (plus slack for timer jitter).
    const dtMedia = video.currentTime - acc.mediaAt;
    if (dtMedia > 0 && dtMedia <= dtWall * video.playbackRate * 1.5 + 0.5) {
      acc.media += dtMedia;
      if (acc.cov.length) markCoverage(acc.cov, acc.mediaAt, video.currentTime);
    }
    acc.mediaAt = video.currentTime;

    acc.wall += dtWall;
    const day = localDayKey(new Date(now));
    acc.days[day] = (acc.days[day] ?? 0) + dtWall;
    acc.last = new Date(now).toISOString();
    acc.dirty = true;

    if (!acc.seeded && acc.wall >= 10) {
      acc.seeded = true;
      void seedWatchFromServer(acc);
    }
    persistWatch(acc);
  }

  function setupWatchTracking(video) {
    video.addEventListener("timeupdate", () => watchTick(video));
    // timeupdate simply stops while paused/seeking, which would leave a stale
    // anchor and bill the gap to the next resume. Drop the anchor explicitly.
    const drop = () => {
      if (watchAcc) watchAcc.tick = 0;
    };
    for (const ev of ["pause", "ended", "seeking", "waiting", "ratechange", "play"])
      video.addEventListener(ev, drop);
  }

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState !== "hidden" || !watchAcc) return;
      watchAcc.tick = 0;
      persistWatch(watchAcc, true);
      void flushWatch();
    },
    { signal },
  );
  // pagehide is the one unload event that fires reliably (bfcache included). A
  // network round-trip won't finish here, so persist locally and let the next
  // page load drain the dirty list.
  window.addEventListener("pagehide", () => persistWatch(watchAcc, true), { signal });

  addInterval(() => {
    void flushWatch();
    void flushPendingWatch();
  }, WATCH_SYNC_MS);
  void flushPendingWatch();

  // ── Difficulty overlay ─────────────────────────────────────────────────────
  // A heatmap of the speed markers, drawn along the bottom of the video: green
  // where you outran it, red where you slowed it down, grey where you never had
  // an opinion. Plus one score — the time-weighted geometric mean rate — so
  // "how comfortable is this video for me" is a glance, not a memory.
  //
  // Rendered into our own fixed-position layer tracking the video's rect rather
  // than injected into the site's player chrome: this script runs on *://*/*, and
  // anything keyed to YouTube's progress-bar DOM would break everywhere else and
  // again the next time YouTube reshuffles its markup.

  const HEAT_BUCKETS = 160;
  const HEAT_MIN_DURATION = 10; // ignore stings, ads, and preview loops
  let heatLayer = null;
  let heatVideo = null;
  let heatRaf = 0;
  let heatUrl = null;
  let heatBroken = false;

  const heatEnabled = () => GM_getValue("lk:heatmap", "1") !== "0";

  function buildHeatLayer() {
    const el = document.createElement("div");
    Object.assign(el.style, {
      position: "fixed",
      zIndex: "2147483000",
      pointerEvents: "none",
      display: "none",
      transition: "opacity .2s",
      font: "600 11px/1.4 system-ui, sans-serif",
    });
    // Built with DOM calls, not innerHTML: YouTube enforces Trusted Types, which
    // rejects string-to-markup assignment exactly as it rejected string-to-code.
    const bar = document.createElement("div");
    bar.dataset.lk = "bar";
    bar.style.cssText =
      "position:absolute;left:0;right:0;bottom:0;height:5px;display:flex;" +
      "border-radius:3px;overflow:hidden;box-shadow:0 0 0 1px rgba(0,0,0,.35)";
    const pill = document.createElement("div");
    pill.dataset.lk = "pill";
    pill.style.cssText =
      "position:absolute;right:8px;bottom:12px;padding:3px 8px;border-radius:999px;" +
      "color:#fff;background:rgba(0,0,0,.72);backdrop-filter:blur(6px);white-space:nowrap";
    // Playhead. A sibling of the bar, not a child: paintHeatmap() replaces the
    // bar's children wholesale, which would wipe a nested marker on every repaint.
    const head = document.createElement("div");
    head.dataset.lk = "head";
    head.style.cssText =
      "position:absolute;bottom:0;width:2px;height:9px;background:#fff;" +
      "box-shadow:0 0 3px rgba(0,0,0,.9);border-radius:1px;transform:translateX(-1px);display:none";
    el.append(bar, head, pill);
    document.body.appendChild(el);
    return el;
  }

  /**
   * Markers for the video *currently on screen*.
   *
   * YouTube reuses the same <video> element across SPA navigations, and
   * observeVideos() WeakSets each element so it is only ever set up once — so
   * without re-keying here the speed map still holds the PREVIOUS video's
   * markers. That mis-drew this overlay and, worse, made auto-speed apply the
   * last video's timings to the new one.
   */
  function markersForCurrentVideo(video) {
    const url = normalizeUrl(location.href);
    if (url !== heatUrl) {
      heatUrl = url;
      videoSpeedMaps.set(
        video,
        new Map(Object.entries(loadLocalMarkers(url).markers).map(([t, s]) => [parseFloat(t), s])),
      );
    }
    return Object.fromEntries(videoSpeedMaps.get(video) ?? []);
  }

  /**
   * Repaint the bar + pill. Never throws.
   *
   * This runs inside observeVideos(), which runs inside main()'s synchronous
   * body — so an exception here does not just break the overlay, it aborts the
   * rest of main() and leaves everything declared below it (offlineReady, the
   * sync timers) permanently in the temporal dead zone. That is precisely what
   * an innerHTML call did on YouTube. Cosmetic code gets a hard boundary.
   */
  function paintHeatmap(video) {
    try {
      paintHeatmapUnsafe(video);
    } catch (err) {
      console.error("[Lianki] Difficulty overlay disabled after error:", err);
      hideHeatmap();
      heatBroken = true;
    }
  }

  function paintHeatmapUnsafe(video) {
    if (heatBroken) return;
    if (!heatEnabled() || !video || !Number.isFinite(video.duration)) return hideHeatmap();
    if (video.duration < HEAT_MIN_DURATION) return hideHeatmap();

    const markers = markersForCurrentVideo(video);
    const { score, label, marked, segments } = videoDifficulty(markers, video.duration);

    heatLayer ??= buildHeatLayer();
    const bar = heatLayer.querySelector('[data-lk="bar"]');
    const pill = heatLayer.querySelector('[data-lk="pill"]');

    const buckets = heatmapBuckets(segments, video.duration, HEAT_BUCKETS);
    bar.replaceChildren(); // not innerHTML="" — Trusted Types rejects that sink
    // Fade the parts you haven't reached yet. A speed marker holds until the next
    // one, so the step function paints the *whole* remaining timeline in the
    // current rate — which reads as a confident judgement about video you have
    // never seen. Opacity separates "measured" from "not yet visited".
    const acc = watchAccFor();
    const played = video.played;
    const seenAt = (t) => {
      const bit = Math.floor(t / COV_BUCKET_S);
      if (acc.cov.length && bit >> 3 < acc.cov.length && acc.cov[bit >> 3] & (1 << (bit & 7)))
        return true;
      for (let i = 0; i < played.length; i++)
        if (t >= played.start(i) && t <= played.end(i)) return true;
      return false;
    };

    const width = video.duration / buckets.length;
    buckets.forEach((rate, i) => {
      const cell = document.createElement("div");
      // Sample both edges and the middle: a 5 s coverage bucket and a heatmap
      // bucket rarely line up, and checking one point drops thin slivers.
      const mid = i * width + width / 2;
      const seen =
        seenAt(i * width) || seenAt(mid) || seenAt(Math.min(video.duration, (i + 1) * width));
      cell.style.cssText = `flex:1;background:${rateColor(rate, seen ? (marked > 0 ? 0.92 : 0.3) : 0.1)}`;
      bar.appendChild(cell);
    });

    // An unrated video still shows the bar, faintly, with the interaction spelled
    // out. Hiding it made "nothing marked yet" and "the overlay is broken" look
    // identical — which is exactly how this got reported as not working.
    if (marked > 0) {
      pill.textContent = `${score.toFixed(2)}× ${label} · ${Math.round(marked * 100)}% marked`;
      pill.style.color = rateColor(score);
      pill.style.opacity = "1";
    } else {
      pill.textContent = US.speedUnrated;
      pill.style.color = "#cbd5e1";
      pill.style.opacity = "0.75";
    }
    heatVideo = video;
    positionHeatmap();
  }

  /** Slide the playhead. Cheap by design — called ~4×/s from timeupdate. */
  function movePlayhead(video) {
    const head = heatLayer?.querySelector('[data-lk="head"]');
    if (!head || heatLayer.style.display === "none") return;
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return (head.style.display = "none");
    head.style.display = "block";
    head.style.left = `${Math.min(100, Math.max(0, (video.currentTime / d) * 100))}%`;
  }

  function positionHeatmap() {
    if (!heatLayer || !heatVideo) return;
    const r = heatVideo.getBoundingClientRect();
    const visible = r.width > 120 && r.height > 80 && r.bottom > 0 && r.top < innerHeight;
    heatLayer.style.display = visible ? "block" : "none";
    if (!visible) return;
    Object.assign(heatLayer.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
  }

  function hideHeatmap() {
    if (heatLayer) heatLayer.style.display = "none";
  }

  const scheduleHeatReposition = () => {
    cancelAnimationFrame(heatRaf);
    heatRaf = requestAnimationFrame(positionHeatmap);
  };
  addEventListener("scroll", scheduleHeatReposition, { passive: true, capture: true, signal });
  addEventListener("resize", scheduleHeatReposition, { passive: true, signal });

  function setupHeatmap(video) {
    // loadedmetadata gives duration; ratechange fires on every marker the user
    // sets, which is exactly when the picture changes.
    for (const ev of ["loadedmetadata", "ratechange", "durationchange"])
      video.addEventListener(ev, () => paintHeatmap(video));
    video.addEventListener("play", () => paintHeatmap(video));
    // Playhead moves on timeupdate (~4 Hz) but only nudges one element's `left`.
    // A full repaint here would rebuild 160 divs four times a second.
    video.addEventListener("timeupdate", () => movePlayhead(video));
    if (Number.isFinite(video.duration) && video.duration > 0) paintHeatmap(video);
    // Markers load asynchronously from the DB after setup; repaint once they land.
    setTimeout(() => paintHeatmap(video), 1500);
  }

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.code !== "KeyH" || !e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      GM_setValue("lk:heatmap", heatEnabled() ? "0" : "1");
      if (heatEnabled()) paintHeatmap(heatVideo ?? $$("video,audio")[0]);
      else hideHeatmap();
      centerTooltip(heatEnabled() ? US.heatOn : US.heatOff);
    },
    { capture: true, signal },
  );

  // Detect and track all video/audio elements
  function observeVideos() {
    if (signal.aborted) return;
    const tracked = new WeakSet();

    const trackVideo = (v) => {
      if (tracked.has(v)) return;
      tracked.add(v);
      setupVideoSpeedTracking(v);
      setupWatchTracking(v);
      setupHeatmap(v);
    };

    // Track existing videos
    $$("video,audio").forEach(trackVideo);

    // Track future videos
    const observer = new MutationObserver(() => {
      $$("video,audio").forEach(trackVideo);
    });
    observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  observeVideos();

  // Periodic sync to DB (every 30s)
  addInterval(async () => {
    try {
      const url = normalizeUrl(location.href);
      const cache = loadLocalMarkers(url);

      if (!cache.dirty) return; // No changes to sync

      const count = Object.keys(cache.markers).length;
      await api("/api/fsrs/speed-markers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, markers: cache.markers }),
      });

      // Mark as synced
      saveLocalMarkers(url, cache.markers, false); // dirty = false
      // Name what was synced and where. A bare "Sync complete" is unfalsifiable:
      // with several syncs running on a timer you cannot tell which one spoke,
      // whether it was this page, or whether anything was actually sent.
      console.log(`[Lianki] Synced ${count} speed markers → ${ORIGIN}/api/fsrs/speed-markers`, {
        url,
        markers: cache.markers,
      });
    } catch (err) {
      logFail("markers-sync", `speed-marker sync for ${normalizeUrl(location.href)}`, err);
      // Keep dirty flag, will retry in 30s
    }
  }, 30_000); // 30 seconds

  // ── Cleanup ────────────────────────────────────────────────────────────────

  // ──────────────────────────────────────────────────────────────────────────
  // Offline-First Integration
  // ──────────────────────────────────────────────────────────────────────────
  /**
   * Offline-First Integration for lianki.user.js
   *
   * This code is inserted into main() to wire up offline functionality.
   * It modifies openDialog() and doReview() to use GM_setValue cache.
   */

  // ── Offline Storage Initialization ──────────────────────────────────────────
  let offlineReady = false;
  let cardStorage, configStorage, queueStorage, localFSRS;
  const deviceId = getOrCreateDeviceId();
  let syncInProgress = false;
  let syncTimer = null;

  // Initialize offline storage (GM_setValue is synchronous — always ready)
  function initOfflineStorage() {
    try {
      cardStorage = new GMCardStorage();
      configStorage = new GMConfigStorage();
      queueStorage = new GMQueueStorage();

      // Load FSRS parameters
      const config = configStorage.getConfig();
      localFSRS = new LocalFSRS(config.fsrsParams);

      offlineReady = true;
      console.log("[Lianki] Offline storage initialized");

      // Start background sync loop
      startBackgroundSync();

      // Prefetch due cards in background
      setTimeout(() => prefetchDueCards(), 2000);
    } catch (err) {
      console.error("[Lianki] Failed to initialize offline storage:", err);
      // Graceful degradation - continue with online-only mode
    }
  }

  // ── Modified openDialog (Offline-First) ─────────────────────────────────────
  const _originalOpenDialog = openDialog;
  openDialog = async function openDialogOffline() {
    if (dialog) return;

    dialog = mountDialog();
    state = { phase: "adding", noteId: null, options: null, error: null, message: null };
    prefetchedNextUrl = null;
    renderDialog();
    dialog.focus();

    const url = normalizeUrl(location.href);

    // A card you deleted stays deleted. `addNote` below fires on merely
    // opening this dialog and carries a fresh HLC, which outranks the
    // tombstone and revives the card server-side — the bug that made one
    // YouTube card undeletable. The local tombstone is the authority here, so
    // say so and add nothing.
    if (offlineReady && cardStorage.isDeleted(url)) {
      state.phase = "deleted";
      state.message = US.youDeleted;
      renderDialog();
      return;
    }

    // Offline-first: Check GM cache
    if (offlineReady) {
      try {
        const cachedCard = cardStorage.getCard(url);

        if (cachedCard) {
          console.log("[Lianki] Using cached card");

          // Instant review from cache!
          state.noteId = cachedCard.note._id;
          state.notes = cachedCard.note.notes ?? "";
          state.notesSynced = !cachedCard.dirty;
          state.phase = "reviewing";
          state.options = localFSRS.calculateOptions(cachedCard.note.card);
          renderDialog();

          // Background: Ensure server has latest (if online)
          if (navigator.onLine && cachedCard.dirty) {
            queueStorage.addToQueue("sync", { url }, cachedCard.hlc);
            tryBackgroundSync();
          }

          // Background: Prefetch next card
          setTimeout(() => prefetchNextCachedCard(), 100);

          return;
        }
      } catch (err) {
        logFail("cache-check", "cache check", err);
        // Fall through to online mode
      }
    }

    // Fallback: Original online behavior
    addNote(url, pageTitle())
      .then(async (note) => {
        state.noteId = note._id;
        state.notes = note.notes ?? "";
        state.notesSynced = true;

        // Save to cache
        if (offlineReady) {
          try {
            cardStorage.setCard(url, note, note.hlc ?? newHLC(deviceId, null));
          } catch (err) {
            console.error("[Lianki] Failed to cache card:", err);
          }
        }

        // Prefetch next URL in background while user reviews this card
        getNextUrl()
          .then((data) => {
            prefetchedNextUrl = data.url;
            if (data.url) prefetchNextPage(data.url);
          })
          .catch(() => {});

        // Use options from add-card response if available (optimization)
        if (note.options) {
          return { options: note.options };
        }

        // Or calculate locally if we have FSRS params
        if (offlineReady && localFSRS) {
          return { options: localFSRS.calculateOptions(note.card) };
        }

        // Fallback for older API versions
        return getOptions(note._id);
      })
      .then((data) => {
        state.phase = "reviewing";
        state.options = data.options;
        renderDialog();
      })
      .catch((err) => {
        // Guest mode: 401 → create local-only card
        if (
          offlineReady &&
          (err?.status === 401 ||
            String(err?.message).includes("401") ||
            String(err?.message).toLowerCase().includes("unauthorized"))
        ) {
          const localNote = {
            _id: "local:" + hashUrl(url),
            url,
            title: pageTitle(),
            card: localFSRS.newCard(),
            notes: "",
            hlc: newHLC(deviceId, null),
          };
          cardStorage.setCard(url, localNote, localNote.hlc, true);
          queueStorage.addToQueue("add", { url, title: pageTitle() }, localNote.hlc);
          state.noteId = localNote._id;
          state.notes = "";
          state.notesSynced = false;
          state.phase = "reviewing";
          state.options = localFSRS.calculateOptions(localNote.card);
          renderDialog();
          return;
        }
        state.phase = "error";
        state.error = err.message;
        state.errorDetails = err.details ?? null;
        renderDialog();
      });
  };

  // ── Modified doReview (Offline-First) ───────────────────────────────────────
  const _originalDoReview = doReview;
  doReview = async function doReviewOffline(rating) {
    if (state.phase !== "reviewing" || !state.noteId) return;

    const url = normalizeUrl(location.href);

    // Offline-first: Update locally
    if (offlineReady) {
      try {
        const cachedCard = cardStorage.getCard(url);

        if (cachedCard && localFSRS) {
          console.log("[Lianki] Applying review locally");

          // Apply review with ts-fsrs
          const reviewResult = localFSRS.applyReview(cachedCard.note.card, rating);

          // Update card
          cachedCard.note.card = reviewResult.card;
          cachedCard.note.log = cachedCard.note.log || [];
          cachedCard.note.log.push(reviewResult.log);

          // Update HLC
          const newHlc = newHLC(deviceId, cachedCard.hlc);
          cardStorage.setCard(url, cachedCard.note, newHlc, true); // dirty = true

          // Queue for server sync
          queueStorage.addToQueue(
            "review",
            {
              url,
              noteId: state.noteId,
              rating,
            },
            newHlc,
          );

          // Find next due card from local cache (excluding the just-reviewed card)
          // Must set prefetchedNextUrl BEFORE afterReview(), because the server
          // hasn't received this review yet and would return the same card.
          try {
            const dueCards = cardStorage.getDueCards(
              2,
              location.origin,
              reviewOrder(),
              readFocus(),
            );
            const normalizedCurrent = normalizeUrl(location.href);
            const nextCard = dueCards.find((c) => c.url !== url && c.url !== normalizedCurrent);
            prefetchedNextUrl = nextCard?.url ?? null;
            if (prefetchedNextUrl) prefetchNextPage(prefetchedNextUrl);
          } catch (e) {
            prefetchedNextUrl = null;
          }

          // Instant feedback!
          const opt = state.options.find((o) => Number(o.rating) === rating);
          await afterReview(fillUs(US.reviewed, { due: opt?.due ?? "?" }));

          // Background sync
          tryBackgroundSync();

          return;
        }
      } catch (err) {
        console.error("[Lianki] Local review failed:", err);
        // Fall through to online mode
      }
    }

    // Fallback: Original online behavior
    try {
      const result = await submitReview(state.noteId, rating);

      // Update cache if available
      if (offlineReady && result.card) {
        try {
          const cachedCard = cardStorage.getCard(url);
          if (cachedCard) {
            cachedCard.note.card = result.card;
            cachedCard.note.log = result.log || cachedCard.note.log;
            cardStorage.setCard(url, cachedCard.note, result.hlc);
          }
        } catch (err) {
          console.error("[Lianki] Failed to update cache:", err);
        }
      }

      // Always update from server (even null) to prevent stale value re-navigating to current card
      prefetchedNextUrl = result.nextUrl ?? null;
      if (result.nextUrl) prefetchNextPage(result.nextUrl);

      const opt = state.options.find((o) => Number(o.rating) === rating);
      await afterReview(fillUs(US.reviewed, { due: opt?.due ?? "?" }));
    } catch (err) {
      state.phase = "error";
      state.error = err.message;
      state.errorDetails = err.details ?? null;
      renderDialog();
    }
  };

  // ── Background Sync ──────────────────────────────────────────────────────────
  function startBackgroundSync() {
    // Sync every 30 seconds
    syncTimer = addInterval(() => {
      if (navigator.onLine && !syncInProgress) {
        tryBackgroundSync();
      }
    }, 30000);

    // Sync when coming online
    window.addEventListener("online", () => {
      console.log("[Lianki] Network online - starting sync");
      tryBackgroundSync();
    });

    // Initial sync
    setTimeout(() => tryBackgroundSync(), 5000);
  }

  /**
   * Take the server's version after a 409.
   *
   * The conflict response already carries `card`, `log` and `serverHLC`, so the
   * losing client has everything it needs to converge immediately. Dropping the
   * queue item without this would leave the local copy permanently behind and
   * marked dirty, which is what made a card look "stuck": reviewed locally,
   * never reconciled, forever pending.
   */
  function adoptServerVersion(item, body) {
    const url = item?.data?.url;
    if (!url || !body?.card) return;
    try {
      const existing = cardStorage.getEntry ? cardStorage.getEntry(url) : cardStorage.getCard(url);
      const note = { ...existing?.note, url, card: body.card, log: body.log ?? [] };
      cardStorage.setCard(url, note, body.serverHLC ?? existing?.hlc ?? null, false);
    } catch (e) {
      console.error("[Lianki] could not adopt server version for", url, e);
    }
  }

  async function tryBackgroundSync() {
    if (syncInProgress || !offlineReady) return;
    if (!navigator.onLine) {
      console.log("[Lianki] Offline - will sync when online");
      return;
    }

    syncInProgress = true;

    try {
      const queue = queueStorage.getQueue();

      if (queue.length === 0) {
        syncInProgress = false;
        return;
      }

      console.log(`[Lianki] Syncing ${queue.length} pending updates...`);

      // Sync in order (HLC sorted)
      for (const item of queue) {
        try {
          await syncQueueItem(item);
          queueStorage.removeFromQueue(item.id);
          console.log(`[Lianki] Synced: ${item.action} ${item.data.url || item.data.noteId}`);
        } catch (err) {
          const status = err?.status;
          logFail("queue", `queued sync of ${item.id}`, err);

          // Classify, do not just count.
          //
          // Every failure used to be treated as transient: bump `retries`, drop
          // after 5. But a 409 ("Server has newer version") and a 404 (the note
          // is gone) can never succeed on a repeat — nothing about trying again
          // changes the server's answer. They burned retries they should never
          // have been given, and because `retries` is a read-modify-write on GM
          // storage shared by every open tab, concurrent tabs lost increments
          // and dead items were retried into the hundreds. Measured on a real
          // browser: one item failed 237 times, and 73 of 230 cards sat
          // unsynced behind the jam.
          //
          const permanent = isPermanentSyncFailure(status);

          if (status === 409) {
            // The server already sent us what it has; adopt it rather than
            // discarding the response and asking again.
            adoptServerVersion(item, err.body);
            queueStorage.removeFromQueue(item.id);
            console.warn(`[Lianki] ${item.id}: server had a newer version — adopted it`);
          } else if (permanent) {
            queueStorage.removeFromQueue(item.id);
            console.warn(`[Lianki] Dropping ${item.id}: HTTP ${status} will not succeed on retry`);
          } else {
            console.error(`[Lianki] Sync failed for ${item.id}:`, err);
            item.retries = (item.retries || 0) + 1;
            if (item.retries > 5) {
              console.warn(`[Lianki] Dropping ${item.id} after 5 retries`);
              queueStorage.removeFromQueue(item.id);
            } else {
              queueStorage.updateQueueItem(item.id, { retries: item.retries });
            }
          }
        }
      }

      // Update last sync time
      configStorage.updateLastSync(newHLC(deviceId, null));

      console.log("[Lianki] Sync complete");
    } finally {
      syncInProgress = false;
    }
  }

  async function syncQueueItem(item) {
    switch (item.action) {
      case "review": {
        const result = await api(
          `/api/fsrs/review/${item.data.rating}/?id=${encodeURIComponent(item.data.noteId)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ hlc: item.hlc }),
          },
        );
        // Clear dirty flag so the card shows as synced in IDB
        if (item.data.url) {
          const cached = cardStorage.getCard(item.data.url);
          if (cached) {
            if (result?.card) cached.note.card = result.card;
            cardStorage.setCard(item.data.url, cached.note, result?.hlc ?? item.hlc, false);
          }
        }
        break;
      }

      case "add": {
        const addResult = await addNote(item.data.url, item.data.title);
        // Update local card with server-assigned ID and clear dirty flag
        if (addResult && item.data.url) {
          const cached = cardStorage.getCard(item.data.url);
          if (cached) {
            if (addResult._id) cached.note._id = addResult._id;
            cardStorage.setCard(item.data.url, cached.note, addResult.hlc ?? item.hlc, false);
          }
        }
        break;
      }

      case "delete":
        await deleteNote(item.data.noteId, item.data.url);
        break;

      case "sync":
        // Just verify card is on server
        await api(`/api/fsrs/get?url=${encodeURIComponent(item.data.url)}`);
        break;
    }
  }

  // ── Prefetch Due Cards ───────────────────────────────────────────────────────
  async function prefetchDueCards() {
    if (!offlineReady || !navigator.onLine) return;

    try {
      console.log("[Lianki] Prefetching due cards...");

      const LIMIT = 20;
      const response = await api(`/api/fsrs/due?limit=${LIMIT}`);
      const dueCards = response.cards || [];

      // Reconcile deletions. This loop only ever added or refreshed cards, so a
      // card deleted from the website stayed in the local index forever and kept
      // being served as "next" — the local store had no way to learn it was gone.
      //
      // Prune against the window the response actually covers.
      //
      // The decision is in @lianki/core/duePrune, not inline here: it was a
      // three-line calculation that deleted a third of the deck when the server
      // sort changed under it, and nothing could test it where it sat. The
      // reasoning, and the two earlier attempts that were wrong in opposite
      // directions, are documented there.
      const live = new Set(dueCards.map((n) => n.url));
      const w = dueWindow(
        dueCards.map((n) => new Date(n.card?.due).getTime()),
        dueCards.length,
        LIMIT,
      );

      for (const stale of cardStorage.getDueCards(9999)) {
        if (live.has(stale.url) || stale.dirty) continue; // dirty = unsynced local edit
        if (!isProvablyDeleted(new Date(stale.note?.card?.due).getTime(), w)) continue;
        console.log(`[Lianki] Dropping locally cached card deleted on the server: ${stale.url}`);
        cardStorage.deleteCard(stale.url);
        if (prefetchedNextUrl === stale.url) prefetchedNextUrl = null;
      }

      for (const note of dueCards) {
        try {
          const url = note.url;
          // getEntry, not getCard: a tombstone must be visible here. getCard
          // hides it, which made every prefetch look like "no local copy" and
          // put the deleted card straight back — delete, resurrect, repeat.
          const existing = cardStorage.getEntry(url);

          // Soft-delete vs incoming card: last write wins (docs/sync-merge-rules.md).
          // A genuinely newer server card resurrects — that is an edit made
          // after the delete — but a stale one never does.
          if (!existing || compareHLC(note.hlc, existing.hlc) > 0) {
            cardStorage.setCard(
              url,
              note,
              note.hlc || newHLC("server", null),
              false, // not dirty
            );
          }
        } catch (err) {
          console.error(`[Lianki] Failed to cache card ${note.url}:`, err);
        }
      }

      console.log(`[Lianki] Prefetched ${dueCards.length} cards`);
    } catch (err) {
      if (isAuthError(err))
        warnOnce(
          "auth:prefetch",
          "[Lianki] Not signed in — using locally cached cards only.",
          err.message,
        );
      else console.error("[Lianki] Prefetch failed:", err);
    }
  }

  async function prefetchNextCachedCard() {
    if (!offlineReady) return;

    try {
      const dueCards = cardStorage.getDueCards(2, location.origin, reviewOrder(), readFocus());
      const normalizedCurrent = normalizeUrl(location.href);
      const nextCard = dueCards.find((c) => c.url !== normalizedCurrent);
      if (nextCard) {
        prefetchNextPage(nextCard.url);
      }
    } catch (err) {
      logFail("prefetch-next", "next-card prefetch", err);
    }
  }

  // ── Initialize on startup ────────────────────────────────────────────────────
  // GM_setValue is synchronous — call directly after api() is defined
  setTimeout(() => {
    initOfflineStorage();
  }, 100);

  // ── Learning Partner on every site (docs/dev-debug-widget.md, "On every site") ──
  // The owner's only, opt-in (debug mode on lianki.com); a no-op for everyone else.
  let stopPartner = () => {};
  if (location.hostname === "docs.google.com") {
    startGdocStream({ origin: ORIGIN, gmFetch, getValue: GM_getValue, setValue: GM_setValue });
  }

  if (!liChat.ownsPortable())
    startPartner({
      origin: ORIGIN,
      src:
        typeof __LK_PARTNER_SRC__ === "string" ? __LK_PARTNER_SRC__ : `${ORIGIN}/partner-embed.js`,
      gmFetch,
      getValue: GM_getValue,
      setValue: GM_setValue,
      deleteValue: GM_deleteValue,
      info: GM_info,
      report: (what, detail) =>
        what === "partner-mode" && detail.startsWith("isolated")
          ? console.debug(`[Lianki] ${what}: ${detail}`)
          : console.error(`[Lianki] ${what}: ${detail}`),
    })
      .then((stop) => {
        if (signal.aborted) stop();
        else stopPartner = stop;
      })
      .catch((err) => console.error("[Lianki] partner failed:", err));

  return () => {
    clearPresence();
    window.LIANKI_USERSCRIPT_INSTALLED = false;
    stopPartner();
    liChat.close();
    ac.abort();
    for (const id of intervals) clearInterval(id);
    intervals.length = 0;
    closeDialog();
    videoObserver?.disconnect();
    fab?.remove();
    fab = null;
  };
}
