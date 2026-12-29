import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CANONICAL_STREAM_URL,
  REPLAY_PAGE,
  backoffMs,
  clean,
  formatLine,
  helloFrame,
  initialState,
  isCanonicalStream,
  keyFromEnvFile,
  matches,
  needsNewHub,
  onFrame,
  onReconnect,
  parseEventFilter,
  parseSubscribeArgs,
  selectStreamCredential,
  type HubEvent,
} from "@/scripts/dev/gh-events-lib";

const pr = (over: Partial<HubEvent> = {}): HubEvent => ({
  kind: "pr",
  action: "opened",
  repo: "snolab/lianki",
  number: 7,
  title: "feat: x",
  url: "https://github.com/snolab/lianki/pull/7",
  author: "snomiao",
  draft: false,
  merged: false,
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
const ping: HubEvent = { kind: "ping", action: "ping", repo: "snolab/lianki", hookId: 1 };
const run = (over: Partial<HubEvent> = {}): HubEvent => ({
  kind: "check",
  action: "completed",
  repo: "snolab/lianki",
  source: "workflow_run",
  name: "CI",
  conclusion: "success",
  branch: "ship/abc",
  sha: "0123456789abcdef",
  prs: [7],
  url: "https://github.com/snolab/lianki/actions/runs/1",
  ...over,
});

const args = (...a: string[]) => {
  const r = parseSubscribeArgs(a);
  if (r instanceof Error) throw r;
  return r;
};

describe("event filters", () => {
  test("GitHub's names, with or without an action", () => {
    expect(parseEventFilter("pull_request")).toEqual({ event: "pull_request" });
    expect(parseEventFilter("pull_request.*")).toEqual({ event: "pull_request" });
    expect(parseEventFilter("issues.opened")).toEqual({ event: "issues", action: "opened" });
    expect(parseEventFilter("workflow_run.failure")).toEqual({
      event: "workflow_run",
      action: "failure",
    });
  });
  test("unknown events and actions are refused, not waited on forever", () => {
    expect(parseEventFilter("deployment")).toBeInstanceOf(Error);
    expect(parseEventFilter("pull_request.edited")).toBeInstanceOf(Error);
    expect(parseEventFilter("issues.closed.x")).toBeInstanceOf(Error);
  });
  test("which filters only the 2026-12 hub can meet", () => {
    const need = (s: string) => needsNewHub(parseEventFilter(s) as never);
    expect(need("pull_request.merged")).toBe(false);
    expect(need("issues")).toBe(false);
    expect(need("ping")).toBe(false);
    expect(need("pull_request.synchronize")).toBe(true);
    expect(need("workflow_run")).toBe(true);
    expect(need("issue_comment")).toBe(true);
  });
});

describe("matches", () => {
  test("defaults: snolab/lianki, every kind but ping", () => {
    const { filter } = args();
    expect(matches(pr(), filter)).toBe(true);
    expect(matches(issue, filter)).toBe(true);
    expect(matches(run(), filter)).toBe(true);
    expect(matches(ping, filter)).toBe(false);
    expect(matches(pr({ repo: "snomiao/infra" }), filter)).toBe(false);
  });
  test("merged is closed with merged set; closed matches both", () => {
    const merged = args("pull_request.merged").filter;
    expect(matches(pr({ action: "closed", merged: true }), merged)).toBe(true);
    expect(matches(pr({ action: "closed", merged: false }), merged)).toBe(false);
    expect(
      matches(pr({ action: "closed", merged: true }), args("pull_request.closed").filter),
    ).toBe(true);
  });
  test("checks: by source, by conclusion, and --pr through their PR list", () => {
    expect(matches(run(), args("workflow_run.completed").filter)).toBe(true);
    expect(matches(run(), args("check_suite").filter)).toBe(false);
    expect(matches(run({ source: "check_suite" }), args("check_suite").filter)).toBe(true);
    expect(matches(run(), args("workflow_run.failure").filter)).toBe(false);
    expect(matches(run({ conclusion: "failure" }), args("workflow_run.failure").filter)).toBe(true);
    expect(matches(run(), args("--pr", "7").filter)).toBe(true);
    expect(matches(run({ prs: [] }), args("--pr", "7").filter)).toBe(false);
  });
  test("reviews by state; inline review comments apart from conversation ones", () => {
    const review: HubEvent = {
      kind: "review",
      action: "submitted",
      repo: "snolab/lianki",
      number: 7,
      state: "approved",
    };
    expect(matches(review, args("pull_request_review.approved").filter)).toBe(true);
    expect(matches(review, args("pull_request_review.changes_requested").filter)).toBe(false);
    expect(matches(review, args("pull_request_review").filter)).toBe(true);
    const talk: HubEvent = { kind: "comment", action: "created", repo: "snolab/lianki", number: 7 };
    const inline: HubEvent = { ...talk, path: "app/x.ts" };
    expect(matches(talk, args("issue_comment").filter)).toBe(true);
    expect(matches(inline, args("issue_comment").filter)).toBe(false);
    expect(matches(inline, args("pull_request_review_comment").filter)).toBe(true);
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
  expect(parseSubscribeArgs(["--gh-repo"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["--since", "-1"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["--timeout", "0"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["--bogus"])).toBeInstanceOf(Error);
  expect(parseSubscribeArgs(["nope"])).toBeInstanceOf(Error);
});

describe("one readable line per event", () => {
  test("each kind", () => {
    expect(formatLine(3, pr({ action: "closed", merged: true }))).toBe(
      '[3] pr merged snolab/lianki#7 "feat: x" by snomiao https://github.com/snolab/lianki/pull/7',
    );
    expect(formatLine(3, pr({ action: "closed" }))).toContain("pr closed");
    expect(formatLine(4, pr({ draft: true }))).toContain("pr opened (draft)");
    expect(formatLine(4, pr({ action: "labeled", label: "bug" }))).toContain("pr labeled [bug]");
    expect(formatLine(5, issue)).toContain("issue closed (not_planned) snolab/lianki#9");
    expect(formatLine(5, { ...issue, action: "labeled", label: "x" })).toContain(
      "issue labeled [x]",
    );
    expect(formatLine(6, ping)).toBe("[6] ping snolab/lianki (hook 1)");
    expect(formatLine(7, run())).toBe(
      '[7] check success snolab/lianki #7 "CI" (workflow_run) ship/abc@01234567 https://github.com/snolab/lianki/actions/runs/1',
    );
    expect(formatLine(7, run({ prs: [], branch: undefined, sha: undefined, url: undefined }))).toBe(
      '[7] check success snolab/lianki "CI" (workflow_run) @ ',
    );
    const push: HubEvent = {
      kind: "push",
      action: "pushed",
      repo: "snolab/lianki",
      branch: "main",
      commits: 2,
      forced: true,
      message: "fix",
      sender: "bot",
    };
    expect(formatLine(8, push)).toBe(
      '[8] push snolab/lianki main 2 commit(s) FORCED "fix" by bot ',
    );
    expect(
      formatLine(8, { ...push, commits: undefined, message: undefined, forced: false }),
    ).toContain('? commit(s) ""');
    expect(
      formatLine(9, {
        kind: "review",
        action: "submitted",
        repo: "r/x",
        number: 1,
        state: "approved",
      }),
    ).toBe("[9] review approved r/x#1 ");
    expect(formatLine(9, { kind: "review", action: "submitted", repo: "r/x" })).toBe(
      "[9] review submitted r/x ",
    );
    expect(
      formatLine(10, { kind: "comment", action: "created", repo: "r/x", number: 2, path: "a.ts" }),
    ).toBe("[10] comment on a.ts r/x#2 ");
    expect(formatLine(10, { kind: "comment", action: "created", repo: "r/x" })).toBe(
      "[10] comment r/x ",
    );
  });
  test("a hostile title cannot forge lines or colours", () => {
    const line = formatLine(1, pr({ title: "x\n[2] pr merged fake\u001b[31m" }));
    expect(line).not.toMatch(/[\n\u001b]/);
    expect(clean(undefined)).toBe("");
  });
});

describe("the stream state machine", () => {
  const ev = (seq: number) => ({ type: "event", seq, event: pr({ number: seq }) });

  test("no --since: no replay, then start at the hub's newest", () => {
    const st = initialState();
    expect(JSON.parse(helloFrame(st, undefined))).toEqual({
      since: Number.MAX_SAFE_INTEGER,
      all: true,
    });
    expect(JSON.parse(helloFrame(st, "k"))).toEqual({
      since: Number.MAX_SAFE_INTEGER,
      all: true,
      auth: "k",
    });
    expect(onFrame(st, { type: "hello", last: 40, more: false })).toEqual({
      do: "live",
      last: 40,
      reset: false,
    });
    expect(st.cursor).toBe(40);
    expect(onFrame(st, ev(41))).toMatchObject({ do: "emit", seq: 41 });
  });

  test("a full page from an old hub (no `more`) means read the next page first", () => {
    const st = initialState(0);
    for (let s = 1; s <= REPLAY_PAGE; s++) onFrame(st, ev(s));
    expect(onFrame(st, { type: "hello", last: 501 })).toEqual({ do: "next-page" });
    expect(st.newHub).toBe(false);
    onReconnect(st);
    expect(JSON.parse(helloFrame(st, "k")).since).toBe(500);
    expect(onFrame(st, ev(501))).toMatchObject({ do: "emit", seq: 501 });
    expect(onFrame(st, { type: "hello", last: 501 })).toMatchObject({ do: "live" });
  });

  test("the new hub's `more` decides, whatever the page size", () => {
    const st = initialState(0);
    onFrame(st, ev(1));
    expect(onFrame(st, { type: "hello", last: 900, more: true })).toEqual({ do: "next-page" });
    expect(st.newHub).toBe(true);
    onReconnect(st);
    // Filtered per client: `last` above what this client sees is not "behind".
    expect(onFrame(st, { type: "hello", last: 900, more: false })).toMatchObject({ do: "live" });
    expect(st.cursor).toBe(900);
  });

  test("a reconnect skips what was already handled", () => {
    const st = initialState(5);
    expect(onFrame(st, ev(5))).toEqual({ do: "skip" });
    expect(onFrame(st, ev(6))).toMatchObject({ do: "emit" });
  });

  test("a hub behind the cursor was reset: start at its newest, say so", () => {
    const st = initialState(700);
    expect(onFrame(st, { type: "hello", last: 3, more: false })).toEqual({
      do: "live",
      last: 3,
      reset: true,
    });
    expect(st.cursor).toBe(3);
  });

  test("a cursor older than the hub's oldest kept event is a gap, said once per connection", () => {
    const st = initialState(10);
    helloFrame(st, "k"); // asks since 10
    for (let s = 116; s < 116 + REPLAY_PAGE; s++) onFrame(st, ev(s));
    expect(onFrame(st, { type: "hello", last: 1115, first: 116, more: true })).toEqual({
      do: "next-page",
      gap: { from: 11, to: 115 },
    });
    onReconnect(st);
    helloFrame(st, "k"); // asks since 615: inside what the hub keeps
    expect(onFrame(st, { type: "hello", last: 1115, first: 116, more: false })).toEqual({
      do: "live",
      last: 1115,
      reset: false,
    });
  });

  test("no gap: since right before first, an empty log, or no replay asked", () => {
    const st = initialState(115);
    helloFrame(st, undefined);
    expect(onFrame(st, { type: "hello", last: 200, first: 116, more: false })).not.toHaveProperty(
      "gap",
    );
    const empty = initialState(0);
    helloFrame(empty, undefined);
    expect(onFrame(empty, { type: "hello", last: 0, first: 0, more: false })).not.toHaveProperty(
      "gap",
    );
    const fresh = initialState();
    helloFrame(fresh, undefined);
    expect(
      onFrame(fresh, { type: "hello", last: 900, first: 116, more: false }),
    ).not.toHaveProperty("gap");
  });

  test("a gap on the live hello", () => {
    const st = initialState(3);
    helloFrame(st, undefined);
    expect(onFrame(st, { type: "hello", last: 50, first: 40, more: false })).toMatchObject({
      do: "live",
      gap: { from: 4, to: 39 },
    });
  });

  test("anything else is ignored", () => {
    const st = initialState();
    expect(onFrame(st, { type: "nope" })).toEqual({ do: "skip" });
    expect(onFrame(st, { type: "event" })).toEqual({ do: "skip" });
  });
});

describe("the stream key is bound to its destination", () => {
  // Inert values only: no real key is read and nothing connects.
  const INERT_DEFAULT = "inert-default-key";
  const INERT_FILE = "inert-file-key";
  const INERT_CUSTOM = "inert-custom-key";
  const noFile = () => {
    throw new Error("the default key file must not be read for this destination");
  };

  test("only the exact canonical hub over TLS counts as canonical", () => {
    expect(isCanonicalStream(CANONICAL_STREAM_URL)).toBe(true);
    for (const url of [
      "ws://webhooks.snomiao.dev/github/stream", // no TLS
      "wss://webhooks.snomiao.dev:8443/github/stream", // another port
      "wss://webhooks.snomiao.dev/other", // another path
      "wss://webhooks.snomiao.dev.evil.example/github/stream", // look-alike host
      "wss://user:pw@webhooks.snomiao.dev/github/stream", // userinfo
      "wss://127.0.0.1/github/stream",
      "wss://webhooks.snomiao.dev/github/stream?x=1", // query
      "wss://webhooks.snomiao.dev/github/stream?", // empty query delimiter
      "wss://webhooks.snomiao.dev/github/stream#x", // fragment
      "wss://webhooks.snomiao.dev/github/stream#", // empty fragment delimiter
      "wss://webhooks.snomiao.dev/github/stream/", // trailing slash
      "wss://WEBHOOKS.snomiao.dev/github/stream", // another spelling
      "wss://webhooks.snomiao.dev:443/github/stream", // explicit port
      "not a url",
    ])
      expect(isCanonicalStream(url)).toBe(false);
  });

  test("the canonical hub gets the default key, from the env first, then the file", () => {
    expect(selectStreamCredential({ WEBHOOKS_STREAM_KEY: INERT_DEFAULT }, noFile)).toEqual({
      url: CANONICAL_STREAM_URL,
      key: INERT_DEFAULT,
      canonical: true,
    });
    expect(selectStreamCredential({}, () => INERT_FILE).key).toBe(INERT_FILE);
    expect(selectStreamCredential({}, () => undefined).key).toBeUndefined();
  });

  test("a custom destination starts keyless: never the default key or its file", () => {
    for (const url of ["ws://127.0.0.1:9", "wss://elsewhere.example/github/stream"]) {
      const got = selectStreamCredential(
        { WEBHOOKS_STREAM_URL: url, WEBHOOKS_STREAM_KEY: INERT_DEFAULT },
        noFile,
      );
      expect(got).toEqual({ url, key: undefined, canonical: false });
    }
  });

  test("the canonical URL with a query or fragment is keyless and never reads the file", () => {
    for (const suffix of ["?x=1", "?", "#x", "#"]) {
      const url = CANONICAL_STREAM_URL + suffix;
      expect(
        selectStreamCredential(
          { WEBHOOKS_STREAM_URL: url, WEBHOOKS_STREAM_KEY: INERT_DEFAULT },
          noFile,
        ),
      ).toEqual({ url, key: undefined, canonical: false });
    }
  });

  test("a custom destination takes only its own explicit key", () => {
    expect(
      selectStreamCredential(
        {
          WEBHOOKS_STREAM_URL: "ws://127.0.0.1:9",
          WEBHOOKS_STREAM_KEY: INERT_DEFAULT,
          WEBHOOKS_CUSTOM_STREAM_KEY: INERT_CUSTOM,
        },
        noFile,
      ).key,
    ).toBe(INERT_CUSTOM);
    // ...and that key never goes to the canonical hub.
    expect(
      selectStreamCredential({ WEBHOOKS_CUSTOM_STREAM_KEY: INERT_CUSTOM }, () => undefined).key,
    ).toBeUndefined();
  });
});

test("the stream key comes from infra's env file", () => {
  expect(keyFromEnvFile("GITHUB_WEBHOOK_SECRET=a\nSTREAM_KEY=abc123\n")).toBe("abc123");
  expect(keyFromEnvFile('export STREAM_KEY="q w"')).toBe("q w");
  expect(keyFromEnvFile("STREAM_KEY=")).toBeUndefined();
  expect(keyFromEnvFile("OTHER=1")).toBeUndefined();
});

test("backoff doubles to 30 s", () => {
  expect([0, 1, 2, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 30_000]);
});

/**
 * The real entry point against a local hub that speaks the protocol: the only
 * match sits on the second replay page (review of #1194). `newHub` sends
 * `more`; the old hub only fills the page.
 */
describe("gh-events.ts against a fixture hub", () => {
  async function hub(opts: {
    events: number;
    newHub: boolean;
    key?: string;
    keyless?: boolean;
    first?: number;
  }) {
    const frames: { since: number; all?: boolean; auth?: string }[] = [];
    const server = Bun.serve({
      // As the client dials it. On every address, macOS also gives out a port that
      // another program holds on 127.0.0.1, and the client reaches that one (1006).
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        return srv.upgrade(req) ? undefined : new Response("ws only", { status: 426 });
      },
      websocket: {
        message(ws, msg) {
          const f = JSON.parse(String(msg)) as { since: number; auth?: string };
          frames.push(f);
          if (f.auth ? f.auth !== opts.key : !opts.keyless) return ws.close(4001, "unauthorized");
          const rows = [];
          const first = opts.first ?? 1;
          const from = Math.max(f.since + 1, first);
          for (let s = from; s <= opts.events && rows.length < REPLAY_PAGE; s++) rows.push(s);
          for (const s of rows)
            ws.send(JSON.stringify({ type: "event", seq: s, event: pr({ number: s }) }));
          const more = rows.length === REPLAY_PAGE && rows.at(-1)! < opts.events;
          ws.send(
            JSON.stringify(
              opts.newHub
                ? { type: "hello", last: opts.events, first: opts.first ?? 1, more }
                : { type: "hello", last: opts.events },
            ),
          );
        },
      },
    });
    return { server, frames };
  }
  const subscribe = async (port: number, env: Record<string, string>, ...a: string[]) => {
    const p = Bun.spawn([process.execPath, "scripts/dev/gh-events.ts", ...a], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: mkdtempSync(join(tmpdir(), "ghev-")),
        WEBHOOKS_STREAM_URL: `ws://127.0.0.1:${port}`,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await p.exited;
    return {
      code,
      out: await new Response(p.stdout).text(),
      err: await new Response(p.stderr).text(),
    };
  };

  for (const newHub of [false, true])
    test(`a match on the second page is found (${newHub ? "new" : "old"} hub)`, async () => {
      const { server, frames } = await hub({ events: 501, newHub, key: "k" });
      try {
        const r = await subscribe(
          server.port!,
          { WEBHOOKS_CUSTOM_STREAM_KEY: "k" },
          "--since",
          "0",
          "--pr",
          "501",
          "--once",
          "--timeout",
          "20",
        );
        expect(r.code).toBe(0);
        expect(r.out).toContain("snolab/lianki#501");
        expect(frames.map((f) => f.since)).toEqual([0, 500]);
      } finally {
        server.stop(true);
      }
    }, 30_000);

  test("keyless: no key needed when the hub serves public events", async () => {
    const { server, frames } = await hub({ events: 3, newHub: true, keyless: true });
    try {
      const r = await subscribe(
        server.port!,
        {},
        "--since",
        "0",
        "--pr",
        "2",
        "--once",
        "--json",
        "--timeout",
        "20",
      );
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toMatchObject({ seq: 2, number: 2 });
      expect(frames[0]).toEqual({ since: 0, all: true });
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("a custom URL never receives the default key", async () => {
    const { server, frames } = await hub({ events: 3, newHub: true, keyless: true });
    try {
      const r = await subscribe(
        server.port!,
        { WEBHOOKS_STREAM_KEY: "inert-default-key" },
        "--since",
        "0",
        "--pr",
        "2",
        "--once",
        "--timeout",
        "20",
      );
      expect(r.code).toBe(0);
      expect(frames[0]).toEqual({ since: 0, all: true });
      expect(JSON.stringify(frames)).not.toContain("inert-default-key");
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("a cursor the hub no longer covers is reported as missed events", async () => {
    const { server } = await hub({ events: 20, newHub: true, keyless: true, first: 11 });
    try {
      const r = await subscribe(
        server.port!,
        {},
        "--since",
        "2",
        "--pr",
        "99",
        "--once",
        "--timeout",
        "2",
      );
      expect(r.code).toBe(124); // nothing matched: it waited past the hello
      expect(r.err).toContain("events 3..10 are no longer kept by the hub");
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("a hub that wants a key: exit 2 without one, 5 with a wrong one", async () => {
    const { server } = await hub({ events: 1, newHub: false, key: "k" });
    try {
      const none = await subscribe(server.port!, {}, "--timeout", "20");
      expect(none.code).toBe(2);
      expect(none.err).toContain("wants a key");
      const wrong = await subscribe(
        server.port!,
        { WEBHOOKS_CUSTOM_STREAM_KEY: "x" },
        "--timeout",
        "20",
      );
      expect(wrong.code).toBe(5);
    } finally {
      server.stop(true);
    }
  }, 30_000);

  test("an old hub and a new-only filter: warns, then --timeout exits 124", async () => {
    const { server } = await hub({ events: 1, newHub: false, key: "k" });
    try {
      const r = await subscribe(
        server.port!,
        { WEBHOOKS_CUSTOM_STREAM_KEY: "k" },
        "workflow_run",
        "--once",
        "--timeout",
        "2",
      );
      expect(r.code).toBe(124);
      expect(r.err).toContain("does not send workflow_run yet");
    } finally {
      server.stop(true);
    }
  }, 30_000);
});
