#!/usr/bin/env bun
/**
 * The pre-push gate's test selection (docs/shipping.md, "Only what changed"):
 * run only the unit tests and qa suites the pushed change can reach. CI uses the same graph for PR unit tests and merge-queue qa selection;
 * full unit coverage runs in merge groups and on main, and Full QA runs
 * after merges.
 *
 *   bun scripts/gate/affected.ts unit   # run the selected unit tests
 *   bun scripts/gate/affected.ts unit --parallel  # …in parallel workers (CI's PR stage)
 *   bun scripts/gate/affected.ts qa     # run qa:all with the selected suites
 *   bun scripts/gate/affected.ts plan   # print both selections, run nothing
 *   bun scripts/gate/affected.ts ci-qa  # the merge queue's suites, for $GITHUB_OUTPUT
 *
 * Changed files: the pushed commits (LIANKI_PUSH_SHAS, space-separated; HEAD
 * when unset) against their merge base with origin/main, plus uncommitted edits
 * to tracked files (the tests run on the working tree). LIANKI_GATE_FULL=1
 * forces the full unit suite with coverage and the full qa:all.
 * LIANKI_GATE_BASE=<sha> diffs <sha>..HEAD instead (the merge queue passes
 * merge_group.base_sha; `ci-qa` below).
 * LIANKI_GATE_CHANGED="lib/a.ts app/b.tsx" stands in for the diff — to ask
 * "what would run if I changed this?" with `plan`.
 *
 * The literals of each code file are cached in node_modules/.cache, keyed by
 * mtime and size, so a rerun reads only the files that changed.
 */
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import {
  CODE_EXT,
  TEST_FILE,
  affectedBy,
  aliasesFrom,
  buildGraph,
  makeRepo,
  parseJsonc,
  pathLiterals,
  planQa,
  planUnit,
  type QaPlan,
  type UnitPlan,
  ciQaSuites,
} from "./affected-lib";
import { SUITES } from "../qa/suites.mjs";

const CACHE = "node_modules/.cache/lianki-affected/literals.json";
const CACHE_VERSION = 1;

function git(args: string[]): string | null {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
  return r.status === 0 ? r.stdout : null;
}
const lines = (s: string | null) => (s ?? "").split("\n").filter(Boolean);

/** Changed paths, or null when there is no merge base to diff against. */
/**
 * The base a pushed sha is diffed against: the remote's current sha for that
 * ref when it is known here and an ancestor of the push (a fast-forward: only
 * what this push adds is new), else the merge base with origin/main. main
 * merges by squash, so its merge base with a long-lived branch never advances
 * and every push would look like the whole branch (2026-11-15: full suite and
 * all QA on each preview push).
 */
export function pushBase(sha: string, remote?: string): string | undefined {
  if (remote && remote !== "-" && /^[0-9a-f]{7,40}$/.test(remote)) {
    const known = git(["cat-file", "-e", `${remote}^{commit}`]);
    const ff = known !== null && git(["merge-base", "--is-ancestor", remote, sha]) !== null;
    if (ff) return remote;
  }
  return git(["merge-base", sha, "origin/main"])?.trim() || undefined;
}

export function changedFiles(env = process.env): string[] | null {
  if (env.LIANKI_GATE_CHANGED) return env.LIANKI_GATE_CHANGED.split(/\s+/).filter(Boolean).sort();
  // The merge queue: everything the group adds on top of main (this PR and
  // the ones queued ahead of it), and nothing uncommitted.
  if (env.LIANKI_GATE_BASE) {
    const diff = git(["diff", "--name-only", "--no-renames", env.LIANKI_GATE_BASE, "HEAD"]);
    return diff === null ? null : lines(diff).sort();
  }
  const shas = (env.LIANKI_PUSH_SHAS || "HEAD").split(/\s+/).filter(Boolean);
  // What the remote already holds for each pushed ref (the hook's <remote_sha>,
  // "-" for a new ref), in the same order as LIANKI_PUSH_SHAS.
  const remotes = (env.LIANKI_PUSH_BASES || "").split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (const [i, sha] of shas.entries()) {
    const base = pushBase(sha, remotes[i]);
    if (!base) return null;
    const diff = git(["diff", "--name-only", "--no-renames", base, sha]);
    if (diff === null) return null;
    for (const f of lines(diff)) out.add(f);
  }
  for (const f of lines(git(["diff", "--name-only", "--no-renames", "HEAD"]))) out.add(f);
  return [...out].sort();
}

type Cache = { v: number; files: Record<string, [number, number, string[]]> };

function literalsOf(files: string[]): Map<string, string[]> {
  let cache: Cache = { v: CACHE_VERSION, files: {} };
  try {
    const c = JSON.parse(readFileSync(CACHE, "utf8"));
    if (c.v === CACHE_VERSION) cache = c;
  } catch {}
  const next: Cache = { v: CACHE_VERSION, files: {} };
  const out = new Map<string, string[]>();
  let read = 0;
  for (const f of files) {
    if (!CODE_EXT.test(f)) continue;
    let fd: number;
    try {
      fd = openSync(f, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    try {
      const st = fstatSync(fd);
      if (st.size > 2 << 20) continue; // generated bundles
      const hit = cache.files[f];
      const lits =
        hit && hit[0] === st.mtimeMs && hit[1] === st.size
          ? hit[2]
          : (read++, pathLiterals(readFileSync(fd, "utf8")));
      next.files[f] = [st.mtimeMs, st.size, lits];
      out.set(f, lits);
    } finally {
      closeSync(fd);
    }
  }
  if (read) {
    try {
      mkdirSync("node_modules/.cache/lianki-affected", { recursive: true });
      writeFileSync(CACHE, JSON.stringify(next));
    } catch {}
  }
  return out;
}

export function plan(env = process.env): { changed: string[]; unit: UnitPlan; qa: QaPlan } {
  if (env.LIANKI_GATE_FULL === "1") {
    const reason = "LIANKI_GATE_FULL=1";
    return { changed: [], unit: { mode: "full", reason }, qa: { mode: "full", reason } };
  }
  const changed = changedFiles(env);
  if (!changed) {
    const reason = "no merge base with origin/main (run `git fetch origin main`)";
    return { changed: [], unit: { mode: "full", reason }, qa: { mode: "full", reason } };
  }
  let affected: Map<string, string> | null = null;
  const all = lines(git(["ls-files", "--cached", "--others", "--exclude-standard"]));
  try {
    if (!all.length) throw new Error("git ls-files gave nothing");
    const ts = parseJsonc(readFileSync("tsconfig.json", "utf8")) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    const repo = makeRepo(all, aliasesFrom(ts.compilerOptions.paths));
    affected = affectedBy(buildGraph(repo, literalsOf(all)), changed);
  } catch (e) {
    console.error(`affected: graph failed: ${(e as Error).message}`);
  }
  const tests = all.filter((f) => TEST_FILE.test(f));
  return {
    changed,
    unit: planUnit(changed, affected, tests),
    qa: planQa(changed, affected, SUITES),
  };
}

const MAX_LIST = 25;

function printUnit(p: UnitPlan, changed: string[]) {
  if (p.mode === "full") {
    console.log(`unit: FULL suite with coverage — ${p.reason}`);
    return;
  }
  console.log(
    `unit: ${p.tests.length} of ${p.total} test files reach the ${changed.length} changed file(s)` +
      (p.tests.length ? "" : " — no unit tests to run (CI runs the full suite)"),
  );
  for (const [t, why] of p.tests.slice(0, MAX_LIST)) console.log(`  ${t}  ← ${why}`);
  if (p.tests.length > MAX_LIST) console.log(`  … and ${p.tests.length - MAX_LIST} more`);
}

function printQa(p: QaPlan) {
  if (p.mode === "full") {
    console.log(`qa: FULL qa:all — ${p.reason}`);
    return;
  }
  if (!p.suites.length) {
    console.log(
      `qa: no qa suite matches the change — none run (CI runs qa:all in the merge queue)`,
    );
    return;
  }
  console.log(`qa: ${p.suites.length} of ${p.total} suites`);
  for (const [id, why] of p.suites) console.log(`  ${id}  ← ${why}`);
}

function run(cmd: string, args: string[]): number {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  return r.status ?? 1;
}

if (import.meta.main) {
  const what = process.argv[2];
  const t = Date.now();
  const p = plan();
  const took = `${Date.now() - t} ms`;
  if (what === "plan") {
    if (process.argv.includes("--json")) console.log(JSON.stringify(p, null, 2));
    else {
      console.log(`changed (${p.changed.length}): ${p.changed.slice(0, 10).join(" ")}`);
      printUnit(p.unit, p.changed);
      printQa(p.qa);
      console.log(`(selected in ${took})`);
    }
    process.exit(0);
  }
  if (what === "unit") {
    printUnit(p.unit, p.changed);
    if (p.unit.mode === "full") process.exit(run("bun", ["test", "--coverage"]));
    if (!p.unit.tests.length) process.exit(0);
    process.exit(
      run("bun", [
        "--config=scripts/gate/bunfig.affected.toml",
        "test",
        // CI's PR stage (ci.yml): test files in parallel worker processes,
        // each file in a fresh global (--parallel implies --isolate).
        ...(process.argv.includes("--parallel") ? ["--parallel"] : []),
        ...p.unit.tests.map(([f]) => `./${f}`),
      ]),
    );
  }
  if (what === "qa") {
    printQa(p.qa);
    if (p.qa.mode === "full") process.exit(run("bun", ["scripts/qa/qa-all.mjs"]));
    if (!p.qa.suites.length) process.exit(0);
    process.exit(
      run("bun", ["scripts/qa/qa-all.mjs", `--suites=${p.qa.suites.map(([id]) => id).join(",")}`]),
    );
  }
  if (what === "ci-qa") {
    // One line for $GITHUB_OUTPUT: `suites=` (empty = the full set) or
    // `suites=<ids>` (the affected ones plus the smoke set). The rest is stderr.
    const ids = ciQaSuites(p.qa, SUITES);
    if (p.qa.mode === "full") console.error(`qa: FULL qa:all — ${p.qa.reason}`);
    else for (const [id, why] of p.qa.suites) console.error(`  ${id}  ← ${why}`);
    console.error(ids ? `merge queue runs: ${ids.join(", ")}` : "merge queue runs: the full set");
    console.log(`suites=${ids ? ids.join(",") : ""}`);
    process.exit(0);
  }
  console.error("usage: bun scripts/gate/affected.ts unit|qa|plan|ci-qa [--json]");
  process.exit(2);
}
