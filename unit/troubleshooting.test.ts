import { describe, expect, test } from "bun:test";
import {
  buildChecks,
  compareVersions,
  detectPresence,
  formatReport,
  isDevBuild,
  verdict,
  type Readings,
} from "@/lib/troubleshooting";
import {
  USERSCRIPT_CONTROL_ATTRIBUTE,
  USERSCRIPT_VERSION_ATTRIBUTE,
} from "@/lib/userscript-install";

/**
 * The /troubleshooting verdicts.
 *
 * Each distinct state here cost real debugging time to tell apart from the
 * outside — "not installed", "installed but disabled", "running but stale",
 * "running but signed out" all looked identical as "the button is missing".
 */
const base: Readings = {
  presence: { running: true, via: "control", version: null },
  status: { version: "2.24.18", cardCount: 343, dueCount: 12, lastSync: Date.now() },
  expectedVersion: "2.24.18",
  localCards: 343,
  signedIn: true,
  cloudCards: 343,
};

const NOT_RUNNING = { running: false, via: null, version: null } as const;

/** A stand-in Document: just what detectPresence reads. */
function fakeDoc(o: { attr?: string; control?: boolean; buttons?: string[] }): Document {
  return {
    documentElement: {
      getAttribute: (n: string) => (n === USERSCRIPT_VERSION_ATTRIBUTE ? (o.attr ?? null) : null),
    },
    querySelector: (sel: string) =>
      sel === `[${USERSCRIPT_CONTROL_ATTRIBUTE}]` && o.control ? {} : null,
    querySelectorAll: () => (o.buttons ?? []).map((textContent) => ({ textContent })),
  } as unknown as Document;
}

describe("seeing the script run", () => {
  test("first-party: lianki.com's live version attribute, with its version", () => {
    expect(detectPresence(fakeDoc({ attr: "2.24.91" }))).toEqual({
      running: true,
      via: "first-party",
      version: "2.24.91",
    });
  });

  test("the floating control by its marker, whatever icon it shows", () => {
    expect(detectPresence(fakeDoc({ control: true, buttons: ["Again"] }))).toMatchObject({
      running: true,
      via: "control",
    });
  });

  test("older versions without the marker: 🔖 unsaved and 📗 saved both count", () => {
    for (const icon of ["\u{1F516}", "\u{1F4D7}"])
      expect(detectPresence(fakeDoc({ buttons: ["Sign in", ` ${icon} `] })).running).toBe(true);
  });

  test("nothing on the page is not running, whatever ran before", () => {
    expect(detectPresence(fakeDoc({ buttons: ["Run again", "\u{1F516} LiCards"] }))).toEqual(
      NOT_RUNNING,
    );
  });
});

describe("version comparison", () => {
  test("orders releases numerically, not as strings", () => {
    // "2.24.9" > "2.24.18" lexicographically, which is the trap.
    expect(compareVersions("2.24.18", "2.24.9")).toBe(1);
    expect(compareVersions("2.24.9", "2.24.18")).toBe(-1);
    expect(compareVersions("2.24.18", "2.24.18")).toBe(0);
  });

  test("a dev build counts as its base release", () => {
    // Telling someone on the dev loader to "update" would be wrong: it is the
    // same code plus local edits.
    expect(compareVersions("2.24.18-dev.218foo", "2.24.18")).toBe(0);
    expect(isDevBuild("2.24.18-dev.218foo")).toBe(true);
    expect(isDevBuild("2.24.18")).toBe(false);
  });

  test("missing segments count as zero rather than NaN", () => {
    expect(compareVersions("2.24", "2.24.0")).toBe(0);
    expect(compareVersions("junk", "0.0.0")).toBe(0);
  });
});

describe("the verdict", () => {
  test("not installed: no button and no status ever written", () => {
    const v = verdict({ ...base, presence: NOT_RUNNING, status: null });
    expect(v.state).toBe("bad");
    expect(v.summary).toMatch(/not installed|disabled/i);
  });

  test("disabled: it ran here before but is not running now", () => {
    // This is the case that wasted the most time — the distinguishing signal
    // is a status key from a previous run with no button today.
    const v = verdict({ ...base, presence: NOT_RUNNING });
    expect(v.state).toBe("warn");
    expect(v.summary).toMatch(/disabled|dev loader/i);
  });

  test("outdated: running, but older than the site expects", () => {
    const v = verdict({
      ...base,
      status: { ...base.status!, version: "2.24.15" },
      expectedVersion: "2.24.18",
    });
    expect(v.state).toBe("warn");
    expect(v.summary).toMatch(/2\.24\.15.*2\.24\.18/);
  });

  test("a dev build is never reported as outdated", () => {
    const v = verdict({
      ...base,
      status: { ...base.status!, version: "2.24.18-dev.abc" },
      expectedVersion: "2.24.18",
    });
    expect(v.state).toBe("ok");
  });

  test("signed out is called out, since cards then stay local", () => {
    const v = verdict({ ...base, signedIn: false });
    expect(v.state).toBe("warn");
    expect(v.summary).toMatch(/signed out|do not sync/i);
  });

  test("all good says so plainly", () => {
    expect(verdict(base).state).toBe("ok");
    expect(verdict(base).summary).toMatch(/checks out/);
  });

  test("first-party mode with its live version and fresh readings is healthy", () => {
    const v = verdict({
      ...base,
      presence: { running: true, via: "first-party", version: "2.24.18" },
    });
    expect(v.state).toBe("ok");
  });

  test("the live version beats an older status left by an earlier run", () => {
    const v = verdict({
      ...base,
      presence: { running: true, via: "first-party", version: "2.24.18" },
      status: { ...base.status!, version: "2.24.10" },
    });
    expect(v.state).toBe("ok");
  });

  test("a live control with no version or status: running, version unknown, never 'up to date'", () => {
    const r = {
      ...base,
      presence: { running: true, via: "control", version: null },
      status: null,
    } as const;
    const out = verdict({ ...r, signedIn: false });
    expect(out.state).toBe("warn");
    expect(out.summary).toMatch(/running, but its version could not be read/);
    expect(out.summary).not.toMatch(/up to date/);
    const signedIn = verdict(r);
    expect(signedIn.state).toBe("unknown");
    expect(signedIn.summary).toMatch(/its version, its last sync/);

    const checks = buildChecks({ ...r, signedIn: false });
    expect(checks.find((c) => c.id === "running")?.value).toBe("yes");
    const version = checks.find((c) => c.id === "version");
    expect(version?.value).toBe("unknown");
    expect(version?.state).toBe("unknown");
    expect(version?.hint).toMatch(/running but did not report its version/);
    expect(version?.hint).not.toMatch(/has not run here/);

    const text = formatReport({ ...r, signedIn: false }, checks, "ua", new Date());
    expect(text).toMatch(/Userscript running on this page: yes/);
    expect(text).toMatch(/Version: unknown/);
    expect(text).toMatch(
      /verdict \(warn\): The userscript is running, but its version could not be read/,
    );
    expect(text).not.toMatch(/up to date|has not run here/);
  });

  test("not running and never ran: the version hint says it has not run here", () => {
    const checks = buildChecks({ ...base, presence: NOT_RUNNING, status: null });
    expect(checks.find((c) => c.id === "version")?.hint).toMatch(/has not run here/);
  });

  test("never synced is not healthy", () => {
    const v = verdict({ ...base, status: { ...base.status!, lastSync: 0 } });
    expect(v.state).toBe("warn");
    expect(v.summary).toMatch(/never synced/);
  });

  test("a sync over a day old is not healthy", () => {
    const now = Date.now();
    const v = verdict(
      { ...base, status: { ...base.status!, lastSync: now - 2 * 86_400_000 } },
      now,
    );
    expect(v.state).toBe("warn");
  });

  test("unreadable readings keep the headline uncertain, naming each", () => {
    const v = verdict({ ...base, cloudCards: null, localCards: null });
    expect(v.state).toBe("unknown");
    expect(v.summary).toMatch(
      /could not read the cards in this browser, the cards in your account/,
    );
    const noStatus = verdict({
      ...base,
      presence: { running: true, via: "first-party", version: "2.24.18" },
      status: null,
    });
    expect(noStatus.state).toBe("unknown");
    expect(noStatus.summary).toMatch(/its last sync/);
  });
});

describe("the checks", () => {
  test("a missing button is the first thing listed, with what to do", () => {
    const checks = buildChecks({ ...base, presence: NOT_RUNNING, status: null });
    expect(checks[0]?.id).toBe("running");
    expect(checks[0]?.state).toBe("bad");
    expect(checks[0]?.hint).toMatch(/manager/i);
  });

  test("an old sync is flagged but a recent one is not", () => {
    const now = Date.now();
    const fresh = buildChecks({ ...base, status: { ...base.status!, lastSync: now } }, now);
    expect(fresh.find((c) => c.id === "lastSync")?.state).toBe("ok");

    const old = buildChecks(
      { ...base, status: { ...base.status!, lastSync: now - 3 * 24 * 3600_000 } },
      now,
    );
    const c = old.find((x) => x.id === "lastSync");
    expect(c?.state).toBe("warn");
    expect(c?.value).toMatch(/3 days ago/);
  });

  test("never-synced is distinguished from stale", () => {
    const checks = buildChecks({ ...base, status: { ...base.status!, lastSync: 0 } });
    expect(checks.find((c) => c.id === "lastSync")?.value).toBe("never");
  });

  test("an unreadable local mirror is 'unknown', not zero", () => {
    // Zero would read as "you have no cards", which is a different problem.
    const checks = buildChecks({ ...base, localCards: null });
    const c = checks.find((x) => x.id === "localMirror");
    expect(c?.state).toBe("unknown");
    expect(c?.value).toMatch(/could not read/);
  });

  test("the cloud row only appears when signed in", () => {
    expect(buildChecks(base).some((c) => c.id === "cloudCards")).toBe(true);
    expect(buildChecks({ ...base, signedIn: false }).some((c) => c.id === "cloudCards")).toBe(
      false,
    );
  });
});

describe("the pasteable report", () => {
  test("carries the browser, versions and every check", () => {
    const checks = buildChecks(base);
    const text = formatReport(base, checks, "Mozilla/5.0 (Macintosh)", new Date(0));
    expect(text).toMatch(/Mozilla\/5\.0 \(Macintosh\)/);
    expect(text).toMatch(/site expects userscript: 2\.24\.18/);
    expect(text).toMatch(/verdict \(ok\):/);
    for (const c of checks) expect(text).toContain(c.label);
  });

  test("the copied report keeps the uncertainty of never/unknown sync", () => {
    const never = { ...base, status: { ...base.status!, lastSync: 0 }, cloudCards: null };
    const text = formatReport(never, buildChecks(never), "ua", new Date());
    expect(text).not.toMatch(/checks out/);
    expect(text).toMatch(/verdict \(warn\): .*never synced/);
    expect(text).toMatch(/Last sync: never/);
    expect(text).toMatch(/UNKNOWN +Cards in your account: could not read/);
    expect(text).toMatch(/seen running: control/);
  });

  test("a healthy report says so, and records how the script was seen", () => {
    const fp = {
      ...base,
      presence: { running: true, via: "first-party", version: "2.24.18" },
    } as const;
    const text = formatReport(fp, buildChecks(fp), "ua", new Date());
    expect(text).toMatch(/verdict \(ok\): Everything checks out/);
    expect(text).toMatch(/seen running: first-party/);
    expect(text).toMatch(/Userscript running on this page: yes \(Lianki site mode\)/);
  });

  test("does not leak what the user is studying", () => {
    // The report describes the installation. Card urls and titles are nobody
    // else's business, and a bug report gets pasted into public issues.
    const text = formatReport(base, buildChecks(base), "ua");
    expect(text).not.toMatch(/https?:\/\/(?!$)/);
  });
});
