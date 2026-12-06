/**
 * The checks behind `/troubleshooting`.
 *
 * Written after a long session of debugging a userscript that turned out to be
 * fine: the floating button was missing, and from the outside there was no way
 * to tell "not installed" from "installed but disabled" from "installed but
 * its dev loader cannot reach its server". Each of those has a different fix,
 * and guessing between them cost hours.
 *
 * Everything here is pure so the verdicts can be tested without a browser; the
 * page supplies the readings.
 */

import { USERSCRIPT_CONTROL_ATTRIBUTE, USERSCRIPT_VERSION_ATTRIBUTE } from "./userscript-install";

/** How the page saw the userscript running right now. */
export type Presence = {
  running: boolean;
  /**
   * "first-party": lianki.com, where the script mirrors cards and shows no
   * floating control, but sets a live version attribute on <html>.
   * "control": its floating card control is on this page (any icon).
   */
  via: "first-party" | "control" | null;
  /** The running script's own version, when it publishes one. */
  version: string | null;
};

const LEGACY_ICONS = new Set(["\u{1F516}", "\u{1F4D7}"]); // 🔖 add, 📗 has a card

/**
 * Detect the running userscript. It runs in an isolated world, so none of its
 * globals are visible; the DOM is shared. A status left in localStorage by an
 * earlier run is history, not presence, and is not read here.
 */
export function detectPresence(doc: Document): Presence {
  const version = doc.documentElement.getAttribute(USERSCRIPT_VERSION_ATTRIBUTE);
  if (version) return { running: true, via: "first-party", version };
  if (doc.querySelector(`[${USERSCRIPT_CONTROL_ATTRIBUTE}]`))
    return { running: true, via: "control", version: null };
  // Versions before the marker: the control button showing 🔖 or 📗.
  const legacy = [...doc.querySelectorAll("button")].some((b) =>
    LEGACY_ICONS.has((b.textContent ?? "").trim()),
  );
  return legacy
    ? { running: true, via: "control", version: null }
    : { running: false, via: null, version: null };
}

/** What the page can observe about the userscript. */
export type Readings = {
  /** Seen running now (detectPresence). */
  presence: Presence;
  /** `localStorage["lk:status"]`: what an earlier run wrote. History, not presence. */
  status: { version: string; cardCount: number; dueCount: number; lastSync: number } | null;
  /** Version the site expects, from `lib/userscript-version.ts`. */
  expectedVersion: string;
  /** Cards in the IndexedDB mirror, or null when it could not be read. */
  localCards: number | null;
  /** Whether /api/fsrs/stats answered as a signed-in user. */
  signedIn: boolean;
  /** Cloud card count, when signed in; null when it could not be read. */
  cloudCards: number | null;
};

export type CheckState = "ok" | "warn" | "bad" | "unknown";

export type Check = {
  id: string;
  label: string;
  value: string;
  state: CheckState;
  /** What to do about it. Empty when nothing is wrong. */
  hint?: string;
};

const MINUTE = 60_000;

/** `1.2.3` → [1,2,3]; a dev suffix (`2.24.18-dev.abc`) keeps its base. */
function parts(v: string): number[] {
  return (v.split("-")[0] ?? "")
    .split(".")
    .map((n) => Number.parseInt(n, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));
}

/**
 * Compare two userscript versions.
 *
 * A dev build (`2.24.18-dev.218foo`) counts as equal to its base release: it
 * is the same code plus local edits, and telling someone running the dev
 * loader to "update" would be wrong.
 */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function isDevBuild(version: string): boolean {
  return /-dev\./.test(version);
}

/** The running version: its live marker first, else the last status it wrote. */
function runningVersion(r: Readings): string | null {
  return r.presence.version ?? r.status?.version ?? null;
}

const DAY = 24 * 60 * MINUTE;

/**
 * The headline: what is actually wrong, in one sentence. "Everything checks
 * out" only when every reading confirms it; a sync that never happened or a
 * reading that failed keeps the headline uncertain, as its row is.
 */
export function verdict(r: Readings, now = Date.now()): { state: CheckState; summary: string } {
  if (!r.presence.running && !r.status) {
    return {
      state: "bad",
      summary:
        "The userscript is not running on this page. Either it is not installed, or it is disabled in your userscript manager.",
    };
  }
  if (!r.presence.running) {
    return {
      state: "warn",
      summary:
        "The userscript has run here before but is not running now — most likely disabled, or its dev loader cannot reach its server.",
    };
  }
  const version = runningVersion(r);
  if (version && !isDevBuild(version) && compareVersions(version, r.expectedVersion) < 0) {
    return {
      state: "warn",
      summary: `The userscript is running, but version ${version} is older than ${r.expectedVersion}. Check for updates in your userscript manager.`,
    };
  }
  if (!r.signedIn) {
    return {
      state: "warn",
      summary: version
        ? "The userscript is running and up to date. You are signed out, so cards stay in this browser and do not sync."
        : "The userscript is running, but its version could not be read here. You are signed out, so cards stay in this browser and do not sync.",
    };
  }
  if (r.status && !r.status.lastSync) {
    return {
      state: "warn",
      summary: "The userscript is running, but it has never synced with your account.",
    };
  }
  if (r.status && now - r.status.lastSync > DAY) {
    return {
      state: "warn",
      summary:
        "The userscript is running, but it has not synced for over a day. Open a page you have a card for.",
    };
  }
  const unread = [
    !version && "its version",
    !r.status && "its last sync",
    r.localCards === null && "the cards in this browser",
    r.cloudCards === null && "the cards in your account",
  ].filter(Boolean);
  if (unread.length) {
    return {
      state: "unknown",
      summary: `The userscript is running, but sync could not be confirmed: could not read ${unread.join(", ")}.`,
    };
  }
  return {
    state: "ok",
    summary: "Everything checks out: the userscript is running, current, and syncing.",
  };
}

export function buildChecks(r: Readings, now = Date.now()): Check[] {
  const checks: Check[] = [];

  const running = r.presence.running;
  checks.push({
    id: "running",
    label: "Userscript running on this page",
    value: running ? (r.presence.via === "first-party" ? "yes (Lianki site mode)" : "yes") : "no",
    state: running ? "ok" : "bad",
    hint: running
      ? undefined
      : "Open your userscript manager and check that Lianki is installed and enabled.",
  });

  const version = runningVersion(r);
  if (version) {
    const dev = isDevBuild(version);
    const cmp = compareVersions(version, r.expectedVersion);
    checks.push({
      id: "version",
      label: "Version",
      value: dev ? `${version} (dev build)` : version,
      state: dev ? "ok" : cmp < 0 ? "warn" : "ok",
      hint:
        !dev && cmp < 0
          ? `Site expects ${r.expectedVersion}. Use "Check for updates" in your manager, or reinstall from /lianki.user.js.`
          : undefined,
    });
  }

  if (r.status) {
    const age = now - r.status.lastSync;
    // An hour is generous: the userscript syncs on page activity, so a quiet
    // tab is normal. Days of silence is not.
    const stale = age > DAY;
    checks.push({
      id: "lastSync",
      label: "Last sync",
      value: r.status.lastSync ? describeAge(age) : "never",
      state: !r.status.lastSync ? "warn" : stale ? "warn" : "ok",
      hint: stale
        ? "Open a page you have a card for; the userscript syncs on activity."
        : undefined,
    });

    checks.push({
      id: "scriptCards",
      label: "Cards in the userscript's own store",
      value: `${r.status.cardCount} (${r.status.dueCount} due)`,
      state: "ok",
    });
  } else {
    if (!version)
      checks.push({
        id: "version",
        label: "Version",
        value: "unknown",
        state: "unknown",
        hint: running
          ? "The userscript is running but did not report its version on this page."
          : "The userscript has never written its status on this site, which means it has not run here.",
      });
    checks.push({
      id: "lastSync",
      label: "Last sync",
      value: "unknown",
      state: "unknown",
    });
  }

  checks.push({
    id: "localMirror",
    label: "Cards mirrored into this browser",
    value: r.localCards === null ? "could not read" : String(r.localCards),
    state: r.localCards === null ? "unknown" : "ok",
  });

  checks.push({
    id: "account",
    label: "Signed in",
    value: r.signedIn ? "yes" : "no",
    state: r.signedIn ? "ok" : "warn",
    hint: r.signedIn ? undefined : "Sign in to sync across devices. Syncing is free.",
  });

  if (r.signedIn) {
    checks.push({
      id: "cloudCards",
      label: "Cards in your account",
      value: r.cloudCards === null ? "could not read" : String(r.cloudCards),
      state: r.cloudCards === null ? "unknown" : "ok",
    });
  }

  return checks;
}

function describeAge(ms: number): string {
  if (ms < MINUTE) return "just now";
  const m = Math.floor(ms / MINUTE);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * The report, as plain text to paste into a bug report.
 *
 * Deliberately excludes card urls and titles: the point is to describe the
 * installation, not to hand over what someone is studying.
 */
export function formatReport(r: Readings, checks: Check[], ua: string, when = new Date()): string {
  const lines = [
    `Lianki troubleshooting report — ${when.toISOString()}`,
    `browser: ${ua}`,
    `site expects userscript: ${r.expectedVersion}`,
    `seen running: ${r.presence.running ? (r.presence.via ?? "yes") : "no"}`,
    "",
    ...checks.map((c) => `${c.state.toUpperCase().padEnd(7)} ${c.label}: ${c.value}`),
  ];
  const v = verdict(r, when.getTime());
  lines.push("", `verdict (${v.state}): ${v.summary}`);
  return lines.join("\n");
}
