import { describe, expect, test } from "bun:test";
import {
  backoffMs,
  formatLine,
  keyFromEnvFile,
  matches,
  parseEventFilter,
  parseSubscribeArgs,
  type HubEvent,
} from "@/scripts/dev/gh-events-lib";

const pr = (over: Partial<Extract<HubEvent, { kind: "pr" }>> = {}): HubEvent => ({
  kind: "pr",
  action: "opened",
  repo: "snolab/lianki",
  number: 7,
  title: "feat: x",
  url: "https://github.com/snolab/lianki/pull/7",
  author: "snomiao",
  draft: false,
  merged: false,
  base: "main",
  head: "snolab:ship/abc",
  ...over,
});
const issue: HubEvent = {
  kind: "issue",
  action: "closed",
  repo: "snolab/lianki",
  number: 9,
  title: "bug",
  url: "https://github.com/snolab/lianki/issues/9",
  author: "someone",
  reason: "not_planned",
};
const ping: HubEvent = { kind: "ping", repo: "snolab/lianki", hookId: 1 };

const args = (...a: string[]) => {
  const r = parseSubscribeArgs(a);
  if (r instanceof Error) throw r;
  return r;
};

describe("event filters", () => {
  test("GitHub's names map to the hub's kinds", () => {
    expect(parseEventFilter("pull_request")).toEqual({ kind: "pr" });
    expect(parseEventFilter("pull_request.*")).toEqual({ kind: "pr" });
    expect(parseEventFilter("issues.opened")).toEqual({ kind: "issue", action: "opened" });
  });
  test("events the hub drops are refused, not waited on forever", () => {
    expect(parseEventFilter("check_suite.completed")).toBeInstanceOf(Error);
    expect(parseEventFilter("pull_request.synchronize")).toBeInstanceOf(Error);
    expect(parseEventFilter("issues.labeled")).toBeInstanceOf(Error);
  });
});

describe("matches", () => {
  test("defaults: snolab/lianki, every PR and issue event, no pings", () => {
    const { filter } = args();
    expect(matches(pr(), filter)).toBe(true);
    expect(matches(issue, filter)).toBe(true);
    expect(matches(ping, filter)).toBe(false);
    expect(matches(pr({ repo: "snomiao/infra" }), filter)).toBe(false);
  });
  test("merged is closed with merged set; closed matches both", () => {
    const merged = args("pull_request.merged").filter;
    expect(matches(pr({ action: "closed", merged: true }), merged)).toBe(true);
    expect(matches(pr({ action: "closed", merged: false }), merged)).toBe(false);
    const closed = args("pull_request.closed").filter;
    expect(matches(pr({ action: "closed", merged: true }), closed)).toBe(true);
  });
  test("--pr, owner wildcards and all repos", () => {
    expect(matches(pr(), args("--pr", "7").filter)).toBe(true);
    expect(matches(pr(), args("--pr", "8").filter)).toBe(false);
    expect(matches(pr({ repo: "snolab/other" }), args("--gh-repo", "snolab/*").filter)).toBe(true);
    expect(matches(pr({ repo: "snomiao/x" }), args("--gh-repo", "snolab/*").filter)).toBe(false);
    expect(matches(pr({ repo: "snomiao/x" }), args("--gh-repo", "all").filter)).toBe(true);
  });
});

test("arguments", () => {
  expect(args("--once", "--since", "0", "--timeout", "60", "--json")).toMatchObject({
    once: true,
    since: 0,
    timeoutSec: 60,
    json: true,
  });
  expect(parseSubscribeArgs(["--pr", "x"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["--gh-repo", "nope"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["--bogus"])).toBeInstanceOf(Error);
});

test("one readable line per event", () => {
  expect(formatLine(3, pr({ action: "closed", merged: true }))).toBe(
    '[3] pr merged snolab/lianki#7 "feat: x" by snomiao https://github.com/snolab/lianki/pull/7',
  );
  expect(formatLine(4, pr({ draft: true }))).toContain("pr opened (draft)");
  expect(formatLine(5, issue)).toContain("issue closed (not_planned) snolab/lianki#9");
  expect(formatLine(6, ping)).toBe("[6] ping snolab/lianki (hook 1)");
});

test("the stream key comes from infra's env file", () => {
  expect(keyFromEnvFile("GITHUB_WEBHOOK_SECRET=a\nSTREAM_KEY=abc123\n")).toBe("abc123");
  expect(keyFromEnvFile('export STREAM_KEY="q w"')).toBe("q w");
  expect(keyFromEnvFile("OTHER=1")).toBeUndefined();
});

test("backoff doubles to 30 s", () => {
  expect([0, 1, 2, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 30_000]);
});
