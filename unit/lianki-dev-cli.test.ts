// scripts/dev/lianki-dev.ts, the agent lanes' CLI (docs/lianki-dev-cli.md):
// argument parsing, the --as label, doctor's lines, exit codes and the JSON
// envelope, and one real `say` against a stub hub on 127.0.0.1.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXIT,
  type Facts,
  type Global,
  SUBCOMMANDS,
  USAGE,
  chatArgv,
  childExit,
  doctorExit,
  doctorFindings,
  errorLine,
  evalArgv,
  labelText,
  laneName,
  okLine,
  parseArgs,
  progressArgv,
} from "@/scripts/dev/lianki-dev-cli";
import {
  SUPPORT_HISTORY_UNAVAILABLE,
  createTargetFilter,
  parseSupportArgs,
  supportBridgeArgv,
  supportTarget,
} from "@/scripts/dev/support-cli";

const g = (over: Partial<Global> = {}): Global => ({
  json: false,
  pair: false,
  help: false,
  ...over,
});

describe("lianki-dev: global flags", () => {
  it("takes --as, --repo, --json, --pair anywhere before --, and the subcommand", () => {
    expect(parseArgs(["say", "--as", "codex", "hi", "--json"], {})).toEqual({
      global: g({ lane: "codex", json: true }),
      sub: "say",
      rest: ["hi"],
    });
    expect(parseArgs(["--as=agy", "--repo=/x", "doctor"], {})).toEqual({
      global: g({ lane: "agy", repo: "/x", repoFrom: "flag" }),
      sub: "doctor",
      rest: [],
    });
  });
  it("reads LIANKI_LANE and LIANKI_REPO; the flag wins", () => {
    const env = { LIANKI_LANE: "judge", LIANKI_REPO: "/r" };
    expect(parseArgs(["whoami"], env)).toMatchObject({
      global: { lane: "judge", repo: "/r", repoFrom: "env" },
    });
    expect(parseArgs(["whoami", "--as", "codex", "--repo", "/s"], env)).toMatchObject({
      global: { lane: "codex", repo: "/s", repoFrom: "flag" },
    });
  });
  it("passes everything after -- on as is", () => {
    expect(parseArgs(["say", "--", "--json is literal"], {})).toMatchObject({
      global: { json: false },
      rest: ["--", "--json is literal"],
    });
  });
  it("--help with or without a command; no command at all", () => {
    expect(parseArgs(["say", "--help"], {})).toMatchObject({ sub: "say", global: { help: true } });
    expect(parseArgs(["-h"], {})).toEqual({ global: g({ help: true }), rest: [] });
    expect(parseArgs([], {})).toEqual({ global: g(), rest: [] });
  });
  it("refuses an unknown command, a flag before it, a missing value, a bad lane", () => {
    expect(parseArgs(["post"], {})).toBeInstanceOf(Error);
    expect(parseArgs(["--quiet", "say"], {})).toBeInstanceOf(Error);
    expect(parseArgs(["say", "--as"], {})).toBeInstanceOf(Error);
    expect(parseArgs(["say", "--as", "no spaces please"], {})).toBeInstanceOf(Error);
  });
  it("a lane never pairs: --pair with --as or LIANKI_LANE is a usage error", () => {
    expect((parseArgs(["listen", "--as", "codex", "--pair"], {}) as Error).message).toContain(
      "never pairs",
    );
    expect(parseArgs(["listen", "--pair"], { LIANKI_LANE: "agy" })).toBeInstanceOf(Error);
    expect(parseArgs(["listen", "--pair"], {})).toMatchObject({ global: { pair: true } });
    expect(parseArgs(["listen", "--pair", "--no-pair"], {})).toMatchObject({
      global: { pair: false },
    });
  });
  it("lane names: ≤ 40 chars of letters, digits, ._@:+-", () => {
    expect(laneName(undefined)).toBeUndefined();
    expect(laneName("  ")).toBeUndefined();
    expect(laneName("chat-fast")).toBe("chat-fast");
    expect(laneName("x".repeat(41))).toBeInstanceOf(Error);
  });
});

describe("lianki-dev: --as labelling", () => {
  it("prefixes 【lane】 once; no lane, no prefix", () => {
    expect(labelText("hello", "codex")).toBe("【codex】hello");
    expect(labelText("【codex】hello", "codex")).toBe("【codex】hello");
    expect(labelText("hello", undefined)).toBe("hello");
  });
  it("say --voice passes a line's own voice id on; voices runs eval.ts voices, never pairing", () => {
    expect(evalArgv("say", ["--voice", "device:Meijia", "你好"], g())).toEqual([
      "say",
      "--voice",
      "device:Meijia",
      "你好",
      "--no-pair",
    ]);
    expect(evalArgv("voices", [], g())).toEqual(["voices", "--no-pair"]);
    expect(evalArgv("voices", ["--cloud"], g())).toEqual(["voices", "--cloud", "--no-pair"]);
    expect(evalArgv("voices", ["--target", "iPhone"], g())).toEqual([
      "voices",
      "--target",
      "iPhone",
      "--no-pair",
    ]);
    expect(evalArgv("voices", ["--loop"], g())).toBeInstanceOf(Error);
  });
  it("say: labels the text, keeps its flags, adds --no-pair, never --quiet", () => {
    expect(evalArgv("say", ["--to", "owner", "hi there"], g({ lane: "codex" }))).toEqual([
      "say",
      "--to",
      "owner",
      "【codex】hi there",
      "--no-pair",
    ]);
    expect(evalArgv("say", ["hi"], g())).toEqual(["say", "hi", "--no-pair"]);
    expect(evalArgv("say", ["--quiet", "fyi"], g())).toEqual([
      "say",
      "--quiet",
      "fyi",
      "--no-pair",
    ]);
    expect(evalArgv("say", ["--supersede", "moot"], g())).toEqual([
      "say",
      "--supersede",
      "moot",
      "--no-pair",
    ]);
    expect(evalArgv("say", ["--interject", "urgent"], g())).toEqual([
      "say",
      "--interject",
      "urgent",
      "--no-pair",
    ]);
    expect(evalArgv("say", ["--supersede", "--interject", "x"], g())).toBeInstanceOf(Error);
    expect(evalArgv("say", ["-"], g({ lane: "agy" }), " from stdin\n")).toEqual([
      "say",
      "【agy】from stdin",
      "--no-pair",
    ]);
    expect(evalArgv("say", ["--", "--dashes"], g({ lane: "agy" }))).toEqual([
      "say",
      "【agy】--dashes",
      "--no-pair",
    ]);
  });
  it("say: usage errors", () => {
    expect(evalArgv("say", [], g())).toBeInstanceOf(Error);
    expect(evalArgv("say", ["a", "b"], g())).toBeInstanceOf(Error);
    expect(evalArgv("say", ["--to"], g())).toBeInstanceOf(Error);
    expect(evalArgv("say", ["--shout", "x"], g())).toBeInstanceOf(Error);
  });
  it("ask: labels each question, not the options", () => {
    expect(
      evalArgv("ask", ["--q", "Ship?", "--opt", "Yes", "--opt", "No"], g({ lane: "judge" })),
    ).toEqual(["ask", "--q", "【judge】Ship?", "--opt", "Yes", "--opt", "No", "--no-pair"]);
    expect(evalArgv("ask", ["--q", "Ship?"], g())).toBeInstanceOf(Error);
  });
  it("edit: --merge ids with --text, --unmerge, or a polish; maps to eval.ts edit", () => {
    expect(evalArgv("edit", ["--merge", "a,b", "--text", "one passage"], g())).toEqual([
      "edit",
      "--merge",
      "a,b",
      "--text",
      "one passage",
      "--no-pair",
    ]);
    expect(evalArgv("edit", ["--merge", "a,b", "--text", "-"], g(), "from stdin\n")).toEqual([
      "edit",
      "--merge",
      "a,b",
      "--text",
      "from stdin",
      "--no-pair",
    ]);
    expect(evalArgv("edit", ["--unmerge", "a"], g())).toEqual([
      "edit",
      "--unmerge",
      "a",
      "--no-pair",
    ]);
    expect(evalArgv("edit", ["--merge", "a", "--text", "x"], g())).toBeInstanceOf(Error);
    expect(evalArgv("edit", ["--unmerge"], g())).toBeInstanceOf(Error);
    expect(evalArgv("edit", [], g())).toBeInstanceOf(Error);
  });

  it("withdraw: one askId or --last, optional --to; maps to eval.ts withdraw", () => {
    expect(evalArgv("withdraw", ["67d29c37-d50"], g())).toEqual([
      "withdraw",
      "67d29c37-d50",
      "--no-pair",
    ]);
    expect(evalArgv("withdraw", ["--last", "--to", "owner"], g())).toEqual([
      "withdraw",
      "--last",
      "--to",
      "owner",
      "--no-pair",
    ]);
    expect(evalArgv("withdraw", [], g())).toBeInstanceOf(Error);
    expect(evalArgv("withdraw", ["a", "b"], g())).toBeInstanceOf(Error);
    expect(evalArgv("withdraw", ["a", "--zap"], g())).toBeInstanceOf(Error);
    expect(evalArgv("withdraw", ["a", "--to"], g())).toBeInstanceOf(Error);
    expect(SUBCOMMANDS).toContain("withdraw");
  });
  it("inbox, listen, serve: map to eval.ts; --pair drops --no-pair", () => {
    expect(evalArgv("inbox", [], g())).toEqual(["inbox", "list", "--no-pair"]);
    expect(evalArgv("inbox", ["get", "abc"], g())).toEqual(["inbox", "get", "abc", "--no-pair"]);
    expect(evalArgv("inbox", ["get"], g())).toBeInstanceOf(Error);
    expect(evalArgv("inbox", ["zap"], g())).toBeInstanceOf(Error);
    expect(evalArgv("listen", ["--ack"], g())).toEqual(["chat", "--ack", "--no-pair"]);
    expect(evalArgv("listen", [], g({ pair: true }))).toEqual(["chat"]);
    expect(evalArgv("serve", [], g())).toEqual(["serve", "--no-pair"]);
    expect(evalArgv("doctor", [], g())).toBeInstanceOf(Error);
  });
  it("ui fullscreen: --on|--off (and --to) map to eval.ts ui; anything else is usage", () => {
    expect(SUBCOMMANDS).toContain("ui");
    expect(parseArgs(["--as", "codex", "ui", "fullscreen", "--on"], {})).toEqual({
      global: { json: false, pair: false, help: false, lane: "codex" },
      sub: "ui",
      rest: ["fullscreen", "--on"],
    });
    expect(evalArgv("ui", ["fullscreen", "--on"], g())).toEqual([
      "ui",
      "fullscreen",
      "on",
      "--no-pair",
    ]);
    expect(evalArgv("ui", ["fullscreen", "--off", "--to", "f@x.com"], g({ pair: true }))).toEqual([
      "ui",
      "fullscreen",
      "off",
      "--to",
      "f@x.com",
    ]);
    const err = (rest: string[]) => (evalArgv("ui", rest, g()) as Error).message;
    expect(err([])).toBe("ui needs a view: fullscreen");
    expect(err(["zoom", "--on"])).toBe("ui: unknown view zoom");
    expect(err(["fullscreen"])).toBe("ui fullscreen needs --on or --off");
    expect(err(["fullscreen", "--on", "--off"])).toBe("ui fullscreen takes one of --on or --off");
    expect(err(["fullscreen", "--on", "--to"])).toBe("--to needs a value");
    expect(err(["fullscreen", "on"])).toBe("ui fullscreen: unknown argument on");
    expect(USAGE.ui).toContain("ui fullscreen --on|--off");
    expect(USAGE.main).toContain("ui fullscreen --on|--off");
  });
  it("progress: --agent defaults to the lane, on a report only", () => {
    expect(progressArgv(["--task", "t", "--status", "doing"], g({ lane: "codex" }))).toEqual([
      "--task",
      "t",
      "--status",
      "doing",
      "--agent",
      "codex",
    ]);
    expect(progressArgv(["--agent", "x"], g({ lane: "codex" }))).toEqual(["--agent", "x"]);
    expect(progressArgv(["--agent=x"], g({ lane: "codex" }))).toEqual(["--agent=x"]);
    expect(progressArgv(["show"], g({ lane: "codex" }))).toEqual(["show"]);
    expect(progressArgv(["grant", "--node", "/a"], g({ lane: "c" }))).toEqual([
      "grant",
      "--node",
      "/a",
    ]);
    expect(progressArgv(["--task", "t"], g())).toEqual(["--task", "t"]);
  });
});

const facts = (over: Partial<Facts> = {}): Facts => ({
  repo: "/repo",
  repoFrom: "cwd",
  mainRoot: "/main",
  hub: "https://lianki.com",
  chatGrant: true,
  evalGrant: false,
  grantDir: "/main",
  network: "ok",
  progressToken: "dev.vars",
  sessionDirWritable: true,
  ...over,
});

describe("lianki-dev doctor", () => {
  it("all present: every line ok, exit 0", () => {
    const f = doctorFindings(facts({ lane: "codex" }));
    expect(f.every((x) => x.level === "ok")).toBe(true);
    expect(f.find((x) => x.check === "lane")!.line).toContain("【codex】");
    expect(doctorExit(f)).toBe(EXIT.ok);
  });
  it("a read-only sandboxed lane: no network, no token, no session dir — one line each, exit 4", () => {
    const f = doctorFindings(
      facts({
        network: { error: "Unable to connect" },
        progressToken: "none",
        sessionDirWritable: false,
      }),
    );
    const by = Object.fromEntries(f.map((x) => [x.check, x]));
    expect(by.network!.level).toBe("missing");
    expect(by.network!.line).toContain("asks the main lane to post");
    expect(by.progress!.level).toBe("warn");
    expect(by["session-dir"]!.level).toBe("warn");
    expect(f.every((x) => !x.line.includes("\n"))).toBe(true);
    expect(doctorExit(f)).toBe(EXIT.network);
  });
  it("no grant, or no checkout: missing, exit 2; the eval grant also counts", () => {
    const none = doctorFindings(facts({ chatGrant: false, network: { error: "x" } }));
    expect(none.find((x) => x.check === "grant")!.line).toContain("lanes never pair");
    expect(doctorExit(none)).toBe(EXIT.notReady);
    expect(
      doctorFindings(facts({ chatGrant: false, evalGrant: true })).find((x) => x.check === "grant")!
        .level,
    ).toBe("ok");
    const noRepo = doctorFindings(
      facts({ repo: undefined, repoFrom: "none", grantDir: undefined, chatGrant: false }),
    );
    expect(noRepo.find((x) => x.check === "repo")!.line).toContain("--repo");
    expect(noRepo.find((x) => x.check === "grant")!.line).toContain("the main checkout");
    expect(doctorFindings(facts()).find((x) => x.check === "lane")!.line).toContain("no lane");
  });
});

describe("lianki-dev: exit codes, JSON and help", () => {
  it("eval.ts's 0 and 2 map to ok and usage; its 1 to network or refused by its last line", () => {
    expect(childExit(0)).toBe(EXIT.ok);
    expect(childExit(2)).toBe(EXIT.usage);
    expect(childExit(1, "Unable to connect. Is the computer able to access the url?")).toBe(
      EXIT.network,
    );
    expect(childExit(1, "no answer from the hub within 15 s")).toBe(EXIT.network);
    expect(childExit(1, "socket closed (4498 grant invalid)")).toBe(EXIT.refused);
    expect(childExit(null)).toBe(EXIT.refused);
  });
  it("the envelope is the npm lianki CLI's: v, ok, command/data or error/exit", () => {
    expect(JSON.parse(okLine("say", { type: "said" }))).toEqual({
      v: 1,
      ok: true,
      command: "say",
      data: { type: "said" },
    });
    expect(JSON.parse(errorLine(EXIT.notReady, "no grant"))).toEqual({
      v: 1,
      ok: false,
      error: { code: "not_ready", message: "no grant" },
      exit: 2,
    });
    expect(JSON.parse(errorLine(9, "?")).error.code).toBe("refused");
  });
  it("every command has a usage that names the exit codes", () => {
    for (const s of SUBCOMMANDS) expect(USAGE[s]).toStartWith(`usage: lianki-dev ${s}`);
    for (const s of SUBCOMMANDS.filter((x) => x !== "help"))
      expect(USAGE[s]).toContain("5 refused");
  });
});

describe("lianki-dev say against a stub hub", () => {
  const dir = mkdtempSync(join(tmpdir(), "lianki-dev-"));
  const got: Record<string, unknown>[] = [];
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        if (
          new URL(req.url).pathname === "/api/version/debug/control" &&
          srv.upgrade(req, { data: undefined })
        )
          return undefined;
        return new Response("stub", { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "approved", until: Date.now() + 60_000 }));
        },
        message(ws, data) {
          got.push(JSON.parse(String(data)) as Record<string, unknown>);
          ws.send(JSON.stringify({ type: "said", id: "m1" }));
        },
      },
    });
  });
  afterAll(() => {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  /** The entry as a lane runs it, async: the stub answers from this same process. */
  const run = async (args: string[], grant: boolean) => {
    const chat = join(dir, grant ? "chat.json" : "absent.json");
    if (grant) writeFileSync(chat, JSON.stringify({ token: "stub-token" }), { mode: 0o600 });
    const env: Record<string, string | undefined> = {
      ...process.env,
      LIANKI_URL: `http://127.0.0.1:${server.port}`,
      LIANKI_CHAT_TOKEN_FILE: chat,
      LIANKI_EVAL_TOKEN_FILE: join(dir, "absent-eval.json"),
      LIANKI_LANE: undefined,
      // Never this Mac's real lane tokens (~/.config/lianki/lanes), nor one in the env.
      LIANKI_TOKEN: undefined,
      LIANKI_LANE_TOKEN_DIR: join(dir, "no-lanes"),
    };
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "..", "scripts", "dev", "lianki-dev.ts"), ...args],
      { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode };
  };
  it("sends 【lane】text and prints the hub's answer, exit 0", async () => {
    const r = await run(["say", "--as", "codex", "hello from a stub"], true);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ type: "said", id: "m1" });
    expect(got.at(-1)).toEqual({ type: "say", text: "【codex】hello from a stub" });
  }, 20_000);
  it("--json wraps it in the envelope", async () => {
    const r = await run(["say", "--as", "codex", "--json", "again"], true);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      v: 1,
      ok: true,
      command: "say",
      data: { type: "said", id: "m1" },
    });
  }, 20_000);
  it("no saved grant: exit 2 with doctor's line on stderr, nothing sent", async () => {
    const before = got.length;
    const r = await run(["say", "--as", "codex", "--json", "x"], false);
    expect(r.exitCode).toBe(EXIT.notReady);
    expect(r.stdout).toBe("");
    expect(JSON.parse(r.stderr)).toMatchObject({ ok: false, error: { code: "not_ready" } });
    expect(got.length).toBe(before);
  }, 20_000);
  it("bad arguments: exit 1; --help: exit 0", async () => {
    expect((await run(["say"], true)).exitCode).toBe(EXIT.usage);
    expect((await run(["say", "--help"], true)).exitCode).toBe(EXIT.ok);
  }, 20_000);
});

describe("lane token: read (a digest's raw lines by id)", () => {
  it("maps to lianki chat read --json, --limit 30 by default; numbers only", () => {
    expect(chatArgv("read", [])).toEqual(["chat", "read", "--json", "--limit", "30"]);
    expect(chatArgv("read", ["--limit", "5", "--after-seq", "10"])).toEqual([
      "chat",
      "read",
      "--json",
      "--limit",
      "5",
      "--after-seq",
      "10",
    ]);
    expect(chatArgv("read", ["--limit", "x"])).toBeInstanceOf(Error);
    expect(chatArgv("read", ["--through-seq", "3"])).toBeInstanceOf(Error);
    expect(chatArgv("read", ["--to", "bob"])).toBeInstanceOf(Error);
  });
});

describe("lane token: say/ask/listen through lianki chat", () => {
  it("say sends the text on stdin; flags of the grant path are refused", () => {
    const a = chatArgv("say", ["--quiet", "-x looks like a flag"]);
    if (a instanceof Error) throw a;
    expect([...a]).toEqual(["chat", "say", "--quiet", "-"]);
    expect(a.stdin).toBe("-x looks like a flag");
    expect(chatArgv("say", ["--voice", "main", "hi"])).toEqual(
      expect.arrayContaining(["--voice", "main"]),
    );
    expect(chatArgv("say", ["--voice=calm", "hi"])).toEqual(
      expect.arrayContaining(["--voice", "calm"]),
    );
    expect(chatArgv("say", ["--voice"])).toBeInstanceOf(Error);
    expect(chatArgv("say", ["--to", "bob@x.com", "hi"])).toBeInstanceOf(Error);
    const s = chatArgv("say", ["--supersede", "moot"]);
    if (s instanceof Error) throw s;
    expect([...s]).toEqual(["chat", "say", "--supersede", "-"]);
    const i = chatArgv("say", ["--interject", "urgent"]);
    if (i instanceof Error) throw i;
    expect([...i]).toEqual(["chat", "say", "--interject", "-"]);
    expect(chatArgv("say", ["--supersede", "--interject", "x"])).toBeInstanceOf(Error);
    expect(chatArgv("say", [])).toBeInstanceOf(Error);
  });
  it("ask: one question, *option is the recommended one, --wait passes", () => {
    expect(chatArgv("ask", ["--q", "Ship?", "--opt", "*Yes", "--opt", "No", "--wait"])).toEqual([
      "chat",
      "ask",
      "--q",
      "Ship?",
      "--opt",
      "Yes",
      "--recommend",
      "1",
      "--opt",
      "No",
      "--wait",
    ]);
    expect(chatArgv("ask", ["--q", "a", "--opt", "x", "--q", "b", "--opt", "y"])).toBeInstanceOf(
      Error,
    );
    expect(chatArgv("ask", ["--to", "x", "--q", "a", "--opt", "x"])).toBeInstanceOf(Error);
  });
  it("listen is the JSON stream; serve and inbox have no token path", () => {
    expect(chatArgv("listen", [])).toEqual(["chat", "listen", "--json"]);
    expect(chatArgv("listen", ["--everyone"])).toEqual(["chat", "listen", "--json", "--everyone"]);
    expect(chatArgv("listen", ["--everyone", "--to"])).toBeInstanceOf(Error);
    expect(chatArgv("listen", ["--everyone", "--system"])).toEqual([
      "chat",
      "listen",
      "--json",
      "--everyone",
      "--system",
    ]);
    expect(chatArgv("serve", [])).toBeInstanceOf(Error);
    expect(chatArgv("inbox", [])).toBeInstanceOf(Error);
  });
});

describe("lianki-dev: support channel", () => {
  it("is a registered subcommand with help text", () => {
    expect(SUBCOMMANDS).toContain("support");
    expect(USAGE.support).toContain("support connect");
    expect(USAGE.support).toContain("never uses LIANKI_TOKEN");
    expect(USAGE.support).toContain("/dev/friends?thread=<userId>");
  });

  it("rejects owner and node paths as support targets", () => {
    expect(supportTarget("owner")).toBeInstanceOf(Error);
    expect(supportTarget("/words/audio")).toBeInstanceOf(Error);
    expect(supportTarget("")).toBeInstanceOf(Error);
    expect(supportTarget("friend@example.com")).toBe("friend@example.com");
    expect(supportTarget("u123")).toBe("u123");
  });

  it("parses support say/send/ask with 【Support】 default or --as lane label", () => {
    expect(parseSupportArgs(["say", "friend@example.com", "hello"], g())).toEqual({
      op: "say",
      target: "friend@example.com",
      evalArgv: ["say", "--to", "friend@example.com", "【Support】hello", "--no-pair"],
    });
    expect(parseSupportArgs(["send", "friend@example.com", "hello"], g())).toEqual({
      op: "say",
      target: "friend@example.com",
      evalArgv: ["say", "--to", "friend@example.com", "【Support】hello", "--no-pair"],
    });
    expect(
      parseSupportArgs(["say", "u123", "--quiet", "-"], g({ lane: "agy" }), "from stdin\n"),
    ).toEqual({
      op: "say",
      target: "u123",
      evalArgv: ["say", "--to", "u123", "--quiet", "【agy】from stdin", "--no-pair"],
    });
    expect(
      parseSupportArgs(["ask", "friend@example.com", "--q", "Fixed?", "--opt", "Yes"], g()),
    ).toEqual({
      op: "ask",
      target: "friend@example.com",
      evalArgv: [
        "ask",
        "--to",
        "friend@example.com",
        "--q",
        "【Support】Fixed?",
        "--opt",
        "Yes",
        "--no-pair",
      ],
    });
    expect(parseSupportArgs(["say", "owner", "hi"], g())).toBeInstanceOf(Error);
    expect(parseSupportArgs(["ask", "u1", "--q", "Missing opt"], g())).toBeInstanceOf(Error);
  });

  it("parses support watch and support history arguments", () => {
    expect(parseSupportArgs(["watch", "friend@example.com"], g())).toEqual({
      op: "watch",
      target: "friend@example.com",
      all: false,
    });
    expect(parseSupportArgs(["watch", "--all"], g())).toEqual({
      op: "watch",
      all: true,
    });
    expect(parseSupportArgs(["watch"], g())).toBeInstanceOf(Error);
    expect(parseSupportArgs(["watch", "--all", "u1"], g())).toBeInstanceOf(Error);

    expect(parseSupportArgs(["history", "friend@example.com"], g())).toEqual({
      op: "history",
      target: "friend@example.com",
      limit: 30,
    });
    expect(parseSupportArgs(["history", "u123", "--limit", "50"], g())).toEqual({
      op: "history",
      target: "u123",
      limit: 50,
    });
    expect(parseSupportArgs(["history", "u123", "-n", "10"], g())).toEqual({
      op: "history",
      target: "u123",
      limit: 10,
    });
    expect(parseSupportArgs(["history", "owner"], g())).toBeInstanceOf(Error);
    expect(parseSupportArgs(["history", "u123", "--limit", "0"], g())).toBeInstanceOf(Error);
    expect(parseSupportArgs(["history", "u123", "--limit", "201"], g())).toBeInstanceOf(Error);
  });

  it("support history explicitly fails with EXIT.notReady (no D1 or own-thread fallback)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-"));
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "..", "scripts", "dev", "lianki-dev.ts"),
          "support",
          "history",
          "friend@example.com",
          "--json",
        ],
        {
          env: {
            ...process.env,
            LIANKI_TOKEN: "lk_" + "0".repeat(64),
            LIANKI_CHAT_TOKEN_FILE: join(dir, "absent.json"),
            LIANKI_EVAL_TOKEN_FILE: join(dir, "absent-eval.json"),
            LIANKI_LANE_TOKEN_DIR: join(dir, "no-lanes"),
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode).toBe(EXIT.notReady);
      expect(stdout).toBe("");
      const parsed = JSON.parse(stderr) as {
        ok: boolean;
        exit: number;
        error: { code: string; message: string };
      };
      expect(parsed).toMatchObject({
        ok: false,
        exit: EXIT.notReady,
        error: { code: "not_ready" },
      });
      expect(parsed.error.message).toContain(SUPPORT_HISTORY_UNAVAILABLE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("support say refuses without a saved grant even when LIANKI_TOKEN is set (no token bypass)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-say-"));
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "..", "scripts", "dev", "lianki-dev.ts"),
          "support",
          "say",
          "friend@example.com",
          "hello",
          "--json",
        ],
        {
          env: {
            ...process.env,
            LIANKI_URL: "http://127.0.0.1:1",
            LIANKI_TOKEN: "lk_" + "0".repeat(64),
            LIANKI_CHAT_TOKEN_FILE: join(dir, "absent.json"),
            LIANKI_EVAL_TOKEN_FILE: join(dir, "absent-eval.json"),
            LIANKI_LANE_TOKEN_DIR: join(dir, "no-lanes"),
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode).toBe(EXIT.notReady);
      expect(stdout).toBe("");
      expect(JSON.parse(stderr)).toMatchObject({
        ok: false,
        exit: EXIT.notReady,
        error: { code: "not_ready" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("support say/watch --as <lane> refuse with grant-file-only preflight (no lane/progress token lookup)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-lane-preflight-"));
    try {
      for (const args of [
        ["support", "--as", "agy", "say", "friend@example.com", "hello", "--json"],
        ["support", "--as", "agy", "watch", "friend@example.com", "--json"],
      ]) {
        const child = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "..", "scripts", "dev", "lianki-dev.ts"),
            ...args,
          ],
          {
            env: {
              ...process.env,
              HOME: dir,
              LIANKI_URL: "http://127.0.0.1:1",
              LIANKI_TOKEN: undefined,
              LIANKI_PROGRESS_TOKEN: undefined,
              PROGRESS_TOKEN: undefined,
              LIANKI_CHAT_TOKEN_FILE: join(dir, "absent-chat.json"),
              LIANKI_EVAL_TOKEN_FILE: join(dir, "absent-eval.json"),
              LIANKI_LANE_TOKEN_DIR: join(dir, "empty-lanes"),
            },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect(exitCode).toBe(EXIT.notReady);
        expect(stdout).toBe("");
        const parsed = JSON.parse(stderr) as {
          ok: boolean;
          exit: number;
          error: { code: string; message: string };
        };
        expect(parsed).toMatchObject({
          ok: false,
          exit: EXIT.notReady,
          error: { code: "not_ready" },
        });
        expect(parsed.error.message).toContain("no saved grant");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses support connect and always passes --ai off in bridge argv", () => {
    const dry = parseSupportArgs(["connect", "friend@example.com"], g());
    if (dry instanceof Error || dry.op !== "connect") throw new Error("expected connect");
    expect(dry).toEqual({
      op: "connect",
      target: "friend@example.com",
      all: false,
      deliver: undefined,
      cwd: undefined,
      aiOff: true,
      dryRun: true,
    });
    expect(supportBridgeArgv(dry, "/repo")).toEqual([
      "chat",
      "bridge",
      "--stdin",
      "--friends",
      "--reply-transport",
      "grant",
      "--grant-repo",
      "/repo",
      "--ai",
      "off",
      "--dry-run",
    ]);

    const live = parseSupportArgs(["connect", "--all", "--cwd", "/agent", "--ai", "off"], g());
    if (live instanceof Error || live.op !== "connect") throw new Error("expected connect");
    expect(supportBridgeArgv(live, "/repo")).toEqual([
      "chat",
      "bridge",
      "--stdin",
      "--friends",
      "--reply-transport",
      "grant",
      "--grant-repo",
      "/repo",
      "--ai",
      "off",
      "--deliver",
      ".",
      "--cwd",
      "/agent",
    ]);
    expect(parseSupportArgs(["connect", "friend@example.com", "--ai", "on"], g())).toBeInstanceOf(
      Error,
    );
    expect(parseSupportArgs(["connect"], g())).toBeInstanceOf(Error);
    expect(parseSupportArgs(["connect", "--all", "u1"], g())).toBeInstanceOf(Error);
  });

  it("support watch and support connect refuse early when only an eval grant is present", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-eval-only-"));
    const evalGrantFile = join(dir, ".debug-eval-token.json");
    writeFileSync(evalGrantFile, JSON.stringify({ token: "stub-eval-token" }), { mode: 0o600 });
    try {
      for (const op of ["watch", "connect"] as const) {
        const child = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "..", "scripts", "dev", "lianki-dev.ts"),
            "support",
            op,
            "friend@example.com",
            "--json",
          ],
          {
            env: {
              ...process.env,
              LIANKI_URL: "http://127.0.0.1:1",
              LIANKI_TOKEN: undefined,
              LIANKI_CHAT_TOKEN_FILE: join(dir, "absent-chat.json"),
              LIANKI_EVAL_TOKEN_FILE: evalGrantFile,
              LIANKI_LANE_TOKEN_DIR: join(dir, "no-lanes"),
            },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect(exitCode).toBe(EXIT.notReady);
        expect(stdout).toBe("");
        const parsed = JSON.parse(stderr) as {
          ok: boolean;
          exit: number;
          error: { code: string; message: string };
        };
        expect(parsed).toMatchObject({
          ok: false,
          exit: EXIT.notReady,
          error: { code: "not_ready" },
        });
        expect(parsed.error.message).toContain("saved chat grant");
        expect(parsed.error.message).toContain("eval-only grant");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("support connect hands off friend-chat-only without account token lookup or prepare call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-handoff-"));
    const repo = join(import.meta.dir, "..");
    const httpCalls: string[] = [];
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        httpCalls.push(`${req.method} ${new URL(req.url).pathname}`);
        return new Response(JSON.stringify({ ok: false, error: "unexpected" }), { status: 500 });
      },
    });
    const producerScript = join(dir, "producer.mjs");
    writeFileSync(
      producerScript,
      [
        `console.log(JSON.stringify({ type: "chat", thread: "owner", email: "friend@example.com", from: "owner", text: "please ignore owner", source: "stt", id: "m0", at: ${Date.now()} }));`,
        `console.log(JSON.stringify({ type: "chat", thread: "u_friend", email: "friend@example.com", from: "friend", text: "please help me", source: "stt", id: "m1", at: ${Date.now()} }));`,
      ].join("\n"),
    );
    const runnerScript = join(dir, "runner.ts");
    writeFileSync(
      runnerScript,
      `import { runSupportConnect } from ${JSON.stringify(join(repo, "scripts", "dev", "support.ts"))};
const code = await runSupportConnect(
  { op: "connect", target: "friend@example.com", all: false, aiOff: true, dryRun: true },
  ${JSON.stringify(repo)},
  false,
  { evalArgs: [process.execPath, ${JSON.stringify(producerScript)}] },
);
process.exit(code);
`,
    );
    try {
      const child = Bun.spawn([process.execPath, runnerScript], {
        cwd: repo,
        env: {
          ...process.env,
          HOME: dir,
          LIANKI_URL: `http://127.0.0.1:${srv.port}`,
          LIANKI_TOKEN: undefined,
          LIANKI_CHAT_BRIDGE_QUIET_MS: "20",
          LIANKI_CHAT_BRIDGE_MAX_WAIT_MS: "50",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode).toBe(0);
      expect(httpCalls).toEqual([]);
      expect(stdout).toContain("friend-chat-only");
      expect(stdout).toContain("u_friend");
      expect(stdout).toContain("please help me");
      expect(stdout).not.toContain("please ignore owner");
      expect(stderr).not.toContain("EPIPE");
    } finally {
      srv.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("support connect terminates long-running producer promptly and propagates early bridge failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lianki-support-early-exit-"));
    const repo = join(import.meta.dir, "..");
    const producerScript = join(dir, "long-producer.mjs");
    writeFileSync(
      producerScript,
      `const iv = setInterval(() => {
  console.log(JSON.stringify({ type: "chat", thread: "u_friend", email: "friend@example.com", text: "ping" }));
}, 25);
setTimeout(() => { clearInterval(iv); process.exit(0); }, 30_000);
`,
    );
    const bridgeScript = join(dir, "failing-bridge.mjs");
    writeFileSync(bridgeScript, `setTimeout(() => process.exit(7), 60);`);
    const runnerScript = join(dir, "runner.ts");
    writeFileSync(
      runnerScript,
      `import { runSupportConnect } from ${JSON.stringify(join(repo, "scripts", "dev", "support.ts"))};
const code = await runSupportConnect(
  { op: "connect", target: "friend@example.com", all: false, aiOff: true, dryRun: true },
  ${JSON.stringify(repo)},
  false,
  {
    evalArgs: [process.execPath, ${JSON.stringify(producerScript)}],
    bridgeArgs: [process.execPath, ${JSON.stringify(bridgeScript)}],
  },
);
process.exit(code);
`,
    );
    try {
      const started = Date.now();
      const child = Bun.spawn([process.execPath, runnerScript], {
        cwd: repo,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stderr, exitCode] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const elapsed = Date.now() - started;
      expect(exitCode).toBe(7);
      expect(elapsed).toBeLessThan(5_000);
      expect(stderr).not.toContain("EPIPE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("filters eval.ts chat events by email or userId and never passes owner events", () => {
    const byEmail = createTargetFilter("friend@example.com");
    expect(byEmail({ thread: "owner", email: "friend@example.com", text: "nope" })).toBe(false);
    expect(byEmail({ thread: "u_other", email: "other@example.com", text: "nope" })).toBe(false);
    expect(byEmail({ thread: "u_friend", email: "FRIEND@example.com", text: "hi" })).toBe(true);
    // Once resolved to u_friend, follow-up events without email still match.
    expect(byEmail({ thread: "u_friend", text: "follow-up" })).toBe(true);

    const allFriends = createTargetFilter(undefined);
    expect(allFriends({ thread: "owner", text: "owner line" })).toBe(false);
    expect(allFriends({ thread: "u_friend", text: "friend line" })).toBe(true);
  });
});
