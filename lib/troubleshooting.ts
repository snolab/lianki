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

/** What the page can observe about the userscript. */
export type Readings = {
  /**
   * Whether the userscript's floating button is in this page's DOM. It runs in
   * an isolated world, so none of its globals are visible — but it appends the
   * button to `document.body`, which a page script can see.
   */
  buttonPresent: boolean;
  /** `localStorage["lk:status"]`, the only thing the Script store exposes. */
  status: { version: string; cardCount: number; dueCount: number; lastSync: number } | null;
  /** Version the site expects, from `lib/userscript-version.ts`. */
  expectedVersion: string;
  /** Cards in the IndexedDB mirror, or null when it could not be read. */
  localCards: number | null;
  /** Whether /api/fsrs/stats answered as a signed-in user. */
  signedIn: boolean;
  /** Cloud card count, when signed in. */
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

/** The headline: what is actually wrong, in one sentence. */
export function verdict(r: Readings): { state: CheckState; message: string } {
  if (!r.buttonPresent && !r.status) {
    return {
      state: "bad",
      message:
        "The userscript is not running on this page. Either it is not installed, or it is disabled in your userscript manager.",
    };
  }
  if (!r.buttonPresent && r.status) {
    return {
      state: "warn",
      message:
        "The userscript has run here before but is not running now — most likely disabled, or its dev loader cannot reach its server.",
    };
  }
  if (r.status && compareVersions(r.status.version, r.expectedVersion) < 0) {
    return {
      state: "warn",
      message: `The userscript is running, but version ${r.status.version} is older than ${r.expectedVersion}. Check for updates in your userscript manager.`,
    };
  }
  if (!r.signedIn) {
    return {
      state: "warn",
      message:
        "The userscript is running and up to date. You are signed out, so cards stay in this browser and do not sync.",
    };
  }
  return {
    state: "ok",
    message: "Everything checks out: the userscript is running, current, and syncing.",
  };
}

export function buildChecks(r: Readings, now = Date.now()): Check[] {
  const checks: Check[] = [];

  checks.push({
    id: "running",
    label: "Userscript running on this page",
    value: r.buttonPresent ? "yes" : "no",
    state: r.buttonPresent ? "ok" : "bad",
    hint: r.buttonPresent
      ? undefined
      : "Open your userscript manager and check that Lianki is installed and enabled.",
  });

  if (r.status) {
    const dev = isDevBuild(r.status.version);
    const cmp = compareVersions(r.status.version, r.expectedVersion);
    checks.push({
      id: "version",
      label: "Version",
      value: dev ? `${r.status.version} (dev build)` : r.status.version,
      state: dev ? "ok" : cmp < 0 ? "warn" : "ok",
      hint:
        !dev && cmp < 0
          ? `Site expects ${r.expectedVersion}. Use "Check for updates" in your manager, or reinstall from /lianki.user.js.`
          : undefined,
    });

    const age = now - r.status.lastSync;
    // An hour is generous: the userscript syncs on page activity, so a quiet
    // tab is normal. Days of silence is not.
    const stale = age > 24 * 60 * MINUTE;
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
    checks.push({
      id: "version",
      label: "Version",
      value: "unknown",
      state: "unknown",
      hint: "The userscript has never written its status on this site, which means it has not run here.",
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
      state: r.cloudCards === null ? "warn" : "ok",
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
    "",
    ...checks.map((c) => `${c.state.toUpperCase().padEnd(7)} ${c.label}: ${c.value}`),
  ];
  const v = verdict(r);
  lines.push("", `verdict: ${v.message}`);
  return lines.join("\n");
}
