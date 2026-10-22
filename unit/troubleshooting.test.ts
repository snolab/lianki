import { describe, expect, test } from "bun:test";
import {
  buildChecks,
  compareVersions,
  formatReport,
  isDevBuild,
  verdict,
  type Readings,
} from "@/lib/troubleshooting";

/**
 * The /troubleshooting verdicts.
 *
 * Each distinct state here cost real debugging time to tell apart from the
 * outside — "not installed", "installed but disabled", "running but stale",
 * "running but signed out" all looked identical as "the button is missing".
 */
const base: Readings = {
  buttonPresent: true,
  status: { version: "2.24.18", cardCount: 343, dueCount: 12, lastSync: Date.now() },
  expectedVersion: "2.24.18",
  localCards: 343,
  signedIn: true,
  cloudCards: 343,
};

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
    const v = verdict({ ...base, buttonPresent: false, status: null });
    expect(v.state).toBe("bad");
    expect(v.message).toMatch(/not installed|disabled/i);
  });

  test("disabled: it ran here before but is not running now", () => {
    // This is the case that wasted the most time — the distinguishing signal
    // is a status key from a previous run with no button today.
    const v = verdict({ ...base, buttonPresent: false });
    expect(v.state).toBe("warn");
    expect(v.message).toMatch(/disabled|dev loader/i);
  });

  test("outdated: running, but older than the site expects", () => {
    const v = verdict({
      ...base,
      status: { ...base.status!, version: "2.24.15" },
      expectedVersion: "2.24.18",
    });
    expect(v.state).toBe("warn");
    expect(v.message).toMatch(/2\.24\.15.*2\.24\.18/);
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
    expect(v.message).toMatch(/signed out|do not sync/i);
  });

  test("all good says so plainly", () => {
    expect(verdict(base).state).toBe("ok");
  });
});

describe("the checks", () => {
  test("a missing button is the first thing listed, with what to do", () => {
    const checks = buildChecks({ ...base, buttonPresent: false, status: null });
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
    expect(text).toMatch(/verdict:/);
    for (const c of checks) expect(text).toContain(c.label);
  });

  test("does not leak what the user is studying", () => {
    // The report describes the installation. Card urls and titles are nobody
    // else's business, and a bug report gets pasted into public issues.
    const text = formatReport(base, buildChecks(base), "ua");
    expect(text).not.toMatch(/https?:\/\/(?!$)/);
  });
});
