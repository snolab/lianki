#!/usr/bin/env bun
/**
 * `lianki-dev`: one CLI for the agent lanes (docs/lianki-dev-cli.md). Each
 * subcommand runs the existing script — eval.ts for say/ask/inbox/listen/serve,
 * the progress.ts modules for progress — so it has no powers of its own: the
 * same saved grant, the same scopes. `--as <lane>` labels a line 【lane】 and
 * never pairs; pairing only with --pair, run by a human. (The npm `lianki`
 * CLI, packages/lianki-cli, is the users' one: cards and settings.)
 *
 *   lianki-dev say --as codex "hello"
 *   lianki-dev doctor
 *   lianki-dev --help · lianki-dev <command> --help
 *
 * Parsing, labels, help texts, exit codes and doctor's lines are in
 * ./lianki-dev-cli.ts; this file only looks things up and spawns.
 */
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  EXIT,
  type Facts,
  type Global,
  type Sub,
  USAGE,
  chatArgv,
  childExit,
  doctorExit,
  doctorFindings,
  errorLine,
  evalArgv,
  okLine,
  parseArgs,
  progressArgv,
  redactArgs,
} from "./lianki-dev-cli";
import {
  PROGRESS_USAGE,
  findAutoEta,
  formatStats,
  parseProgressArgs,
  settleDoneKind,
} from "./progress-args";
import { postProgress, prMerged, progressToken } from "./progress-client";
import { laneToken } from "./lane-listen-lib";
import { parseSupportArgs } from "./support-cli";
import { runSupportConnect, runSupportHistory, runSupportWatch } from "./support";
import { askAnswer, askNode, askQuestions, nodeNote } from "./ask-node";
import { type ProgressDone, type ProgressEntry, progressStats } from "../../lib/progress";

const HUB = (process.env.LIANKI_URL ?? "https://lianki.com").replace(/\/+$/, "");

let json = false;
/** Print an error (with --json, one envelope line on stderr) and exit with `code`. */
function fail(code: number, message: string): never {
  console.error(json ? errorLine(code, message) : `lianki-dev: ${message}`);
  process.exit(code);
}

const isCheckout = (dir: string) => existsSync(join(dir, "scripts", "dev", "eval.ts"));
const git = (cwd: string, ...args: string[]) => {
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", ...args], {
      cwd,
      stderr: "ignore",
    });
    return r.success ? r.stdout.toString().trim() : undefined;
  } catch {
    return undefined;
  }
};

/** The checkout whose scripts run: --repo, LIANKI_REPO, this directory's worktree, else the CLI's own. */
function findRepo(g: Global): { repo?: string; from: Facts["repoFrom"] } {
  if (g.repo) {
    const dir = resolve(g.repo);
    const top = git(dir, "--show-toplevel") ?? dir;
    return isCheckout(top) ? { repo: top, from: g.repoFrom ?? "flag" } : { from: "none" };
  }
  const top = git(process.cwd(), "--show-toplevel");
  if (top && isCheckout(top)) return { repo: top, from: "cwd" };
  const own = resolve(dirname(realpathSync(import.meta.path)), "..", "..");
  return isCheckout(own) ? { repo: own, from: "cli" } : { from: "none" };
}

/** The main checkout (where eval.ts keeps the grants), found as eval-socket.ts's mainRoot does. */
const mainRootOf = (repo: string) => {
  const common = git(join(repo, "scripts", "dev"), "--git-common-dir");
  return common ? dirname(common) : repo;
};
const grantFile = (repo: string, name: string, env: string) =>
  process.env[env] ? resolve(process.env[env]!) : join(mainRootOf(repo), name);

/** LIANKI_TOKEN when it is an API token (lk_…): the hub takes one holding `progress` on the same route. */
const apiTokenEnv = () => {
  const t = process.env.LIANKI_TOKEN?.trim() ?? "";
  return /^lk_[0-9a-f]{64}$/.test(t) ? t : undefined;
};

function progressSource(repo: string | undefined, rest: string[]): Facts["progressToken"] {
  if (rest.includes("--token") || rest.some((a) => a.startsWith("--token="))) return "flag";
  if (process.env.LIANKI_PROGRESS_TOKEN || process.env.PROGRESS_TOKEN) return "env";
  if (repo && progressToken(undefined, repo)) return "dev.vars";
  return apiTokenEnv() ? "env" : "none";
}

async function reach(hub: string): Promise<Facts["network"]> {
  try {
    await fetch(hub, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(4000) });
    return "ok";
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0]!.slice(0, 120) };
  }
}

/** Only whether things exist: grant files are never opened here. */
async function facts(g: Global, rest: string[], network: boolean): Promise<Facts> {
  const { repo, from } = findRepo(g);
  const sessionDir = join(homedir(), ".config", "lianki");
  let sessionDirWritable = false;
  try {
    accessSync(existsSync(sessionDir) ? sessionDir : homedir(), constants.W_OK);
    sessionDirWritable = true;
  } catch {}
  const chat = repo && grantFile(repo, ".debug-chat-token.json", "LIANKI_CHAT_TOKEN_FILE");
  const ev = repo && grantFile(repo, ".debug-eval-token.json", "LIANKI_EVAL_TOKEN_FILE");
  return {
    ...(g.lane ? { lane: g.lane } : {}),
    ...(repo ? { repo, mainRoot: mainRootOf(repo), grantDir: dirname(chat as string) } : {}),
    repoFrom: from,
    hub: HUB,
    chatGrant: !!chat && existsSync(chat),
    evalGrant: !!ev && existsSync(ev),
    network: network ? await reach(HUB) : { error: "not checked" },
    progressToken: progressSource(repo, rest),
    sessionDirWritable,
    ...(g.lane ? { laneToken: laneToken(g.lane).from } : {}),
  };
}

/** Read a stream to its end, passing it on to `to` unless `quiet`; resolves with all of it. */
async function drain(stream: ReadableStream<Uint8Array>, to: NodeJS.WriteStream, quiet: boolean) {
  const dec = new TextDecoder();
  let all = "";
  for await (const chunk of stream) {
    const s = dec.decode(chunk, { stream: true });
    if (!quiet) to.write(s);
    all += s;
  }
  return all;
}

/**
 * Run `eval.ts <argv>` from `repo`. Its stderr is passed on and its last line
 * kept, to tell a network failure from a refusal. With --json on a one-shot
 * command its stdout becomes the envelope's data.
 */
async function runEval(
  sub: Sub,
  repo: string,
  argv: string[],
  seen?: (out: string) => Promise<void>,
): Promise<number> {
  const wrap = json && sub !== "listen" && sub !== "serve";
  const child = Bun.spawn([process.execPath, join(repo, "scripts", "dev", "eval.ts"), ...argv], {
    cwd: repo,
    stdin: "inherit",
    stdout: wrap || seen ? "pipe" : "inherit",
    stderr: "pipe",
  });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
  const [out, err] = await Promise.all([
    wrap || seen ? drain(child.stdout as ReadableStream<Uint8Array>, process.stdout, wrap) : "",
    drain(child.stderr as ReadableStream<Uint8Array>, process.stderr, json),
  ]);
  const last = err.trim().split("\n").at(-1) ?? "";
  const code = childExit(await child.exited, last);
  if (code !== EXIT.ok) {
    if (json) console.error(errorLine(code, last || `eval.ts exited with ${code}`));
    return code;
  }
  await seen?.(out);
  if (wrap) {
    let data: unknown = out.trim();
    try {
      data = JSON.parse(out);
    } catch {}
    console.log(okLine(sub, data));
  }
  return code;
}

/** `lianki chat …` from this checkout's packages/lianki-cli; LIANKI_TOKEN passes through the environment. */
async function runChat(
  sub: Sub,
  repo: string,
  rest: string[],
  stdin?: string,
  seen?: (out: string) => Promise<void>,
): Promise<number> {
  const argv = chatArgv(sub, rest, stdin);
  if (argv instanceof Error) fail(EXIT.usage, argv.message);
  const cli = join(repo, "packages", "lianki-cli", "lianki.mjs");
  // An ask on a node reads the answer back as JSON (askAnswer).
  const asJson = json || !!seen;
  const child = Bun.spawn(
    [process.execPath, cli, ...argv, ...(asJson && !argv.includes("--json") ? ["--json"] : [])],
    {
      cwd: repo,
      env: { ...process.env, LIANKI_URL: HUB },
      stdin: argv.stdin !== undefined ? new TextEncoder().encode(argv.stdin) : "inherit",
      stdout: seen ? "pipe" : "inherit",
      stderr: "inherit",
    },
  );
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
  const out = seen
    ? await drain(child.stdout as ReadableStream<Uint8Array>, process.stdout, false)
    : "";
  const code = await child.exited;
  if (code === 0) await seen?.(out);
  return code;
}

/**
 * A note on a node (ask cards, docs/lianki-dev-cli.md "Asks on a node"),
 * keeping its title and status. `must`: a node missing from the tree stops
 * the ask (exit 2); otherwise a failure only warns.
 */
async function noteOn(
  node: string,
  note: string,
  g: Global,
  repo: string,
  must: boolean,
): Promise<void> {
  const warn = (msg: string) => (must ? fail(EXIT.notReady, msg) : console.error(`ask: ${msg}`));
  const token = progressToken(undefined, repo);
  if (!token) return void warn(`no progress token: the ask is not noted on ${node}`);
  const tree = await postProgress(HUB, token, "", undefined);
  const entry =
    tree instanceof Error
      ? undefined
      : (tree.entries as ProgressEntry[] | undefined)?.find((e) => e.id === node);
  if (!entry)
    return void warn(
      `${node} is not in the state tree: report it first (lianki-dev progress --path ${node} …)`,
    );
  const res = await postProgress(HUB, token, "", nodeNote(entry, note, g.lane));
  if (res instanceof Error) warn(`not noted on ${node}: ${res.message}`);
}

async function progress(g: Global, rest: string[], repo: string | undefined): Promise<number> {
  let argv = progressArgv(rest, g);
  // --eta auto[:<kind>]: the estimate skill's P5-P95 (scripts/dev/estimate.ts).
  if (findAutoEta(argv)) {
    const { resolveAutoEta } = await import("./estimate");
    const r = await resolveAutoEta(
      argv,
      (flag) =>
        progressToken(flag, repo) ??
        apiTokenEnv() ??
        (g.lane ? laneToken(g.lane).token : undefined),
    );
    if (r instanceof Error) fail(EXIT.usage, `progress: ${r.message}\n${PROGRESS_USAGE}`);
    if (r.note) console.error(`progress: ${r.note}`);
    argv = r.argv;
  }
  const cmd = parseProgressArgs(argv);
  if (cmd instanceof Error) fail(EXIT.usage, `progress: ${cmd.message}\n${PROGRESS_USAGE}`);
  if (cmd.cmd === "report" && cmd.warning) console.error(`progress: warning: ${cmd.warning}`);
  // A progress token first; else the lane's API token (LIANKI_TOKEN, or its
  // ~/.config/lianki/lanes/<lane>.token) when it holds `progress`: the hub
  // then records every report as the token's name (docs/lianki-dev-cli.md).
  const token =
    progressToken(cmd.token, repo) ??
    apiTokenEnv() ??
    (g.lane ? laneToken(g.lane).token : undefined);
  if (!token)
    fail(
      EXIT.notReady,
      "progress: no token (--token, LIANKI_PROGRESS_TOKEN, PROGRESS_TOKEN in .dev.vars, or LIANKI_TOKEN with the progress permission)",
    );
  const [path, body] =
    cmd.cmd === "report"
      ? ["", settleDoneKind(cmd.report, prMerged)]
      : cmd.cmd === "ack"
        ? ["/ack", { code: cmd.code }]
        : cmd.cmd === "grant"
          ? ["/grant", { node: cmd.node, agent: cmd.agent, ttl: cmd.ttl }]
          : cmd.cmd === "resolve"
            ? ["/resolve", { id: cmd.id, note: cmd.note }]
            : cmd.cmd === "stats"
              ? ["/stats", undefined]
              : ["", undefined];
  const res = await postProgress(HUB, token, path, body);
  if (res instanceof Error) {
    // postProgress words an HTTP refusal "<status> <body>"; anything else did not reach it.
    const http = /^\d{3} /.test(res.message);
    fail(http ? EXIT.refused : EXIT.network, `progress: ${res.message}`);
  }
  if (json) console.log(okLine("progress", res));
  else if (cmd.cmd === "show") console.log(JSON.stringify(res, null, 2));
  else if (cmd.cmd === "stats") {
    const done = (res.done ?? []) as ProgressDone[];
    console.log(
      formatStats(progressStats(done, { agent: cmd.agent, since: Date.now() - cmd.since })),
    );
  } else if (cmd.cmd === "grant") console.log(res.token);
  else if (cmd.cmd === "resolve")
    console.log(
      `progress: resolved ${(res.resolved as string[]).join(", ") || "nothing (already done)"}`,
    );
  else {
    const e = res.entry as { id: string; status: string; rev: number };
    console.log(`progress: ${e.id} ${e.status} (rev ${e.rev}, ${res.readers ?? 0} watching)`);
  }
  return EXIT.ok;
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed instanceof Error) {
    json = process.argv.includes("--json");
    fail(EXIT.usage, `${parsed.message}\n${json ? "" : USAGE.main}`.trim());
  }
  const { global: g } = parsed;
  let rest = parsed.rest;
  json = g.json;
  let sub: Sub | undefined = parsed.sub;
  if (!sub || sub === "help") {
    const topic = sub === "help" ? (rest[0] as Sub | undefined) : undefined;
    console.log(topic && USAGE[topic] ? USAGE[topic] : USAGE.main);
    return sub || g.help ? EXIT.ok : EXIT.usage;
  }
  if (g.help) {
    console.log(USAGE[sub]);
    return EXIT.ok;
  }
  if (sub === "redact") {
    // His own session confirms it in the browser; nothing is sent from here.
    const r = redactArgs(rest, g);
    if (r instanceof Error) fail(EXIT.usage, `${r.message}\n${json ? "" : USAGE.redact}`.trim());
    if (json) console.log(okLine("redact", { id: r.id, url: r.url }));
    else console.log(r.url);
    if (r.open) Bun.spawnSync([process.platform === "darwin" ? "open" : "xdg-open", r.url]);
    return EXIT.ok;
  }
  if (sub === "whoami" || sub === "doctor") {
    const f = await facts(g, rest, sub === "doctor");
    if (sub === "whoami") {
      const who = {
        lane: f.lane ?? null,
        repo: f.repo ?? null,
        repoFrom: f.repoFrom,
        mainRoot: f.mainRoot ?? null,
        hub: f.hub,
        grant: f.chatGrant ? "chat" : f.evalGrant ? "eval" : "none",
        progressToken: f.progressToken,
        pairing: g.pair ? "on" : "off",
      };
      if (json) console.log(okLine("whoami", who));
      else for (const [k, v] of Object.entries(who)) console.log(`${k}: ${v ?? "-"}`);
      return f.repo ? EXIT.ok : EXIT.notReady;
    }
    const findings = doctorFindings(f);
    const code = doctorExit(findings);
    if (json)
      console.log(
        JSON.stringify({
          v: 1,
          ok: code === EXIT.ok,
          command: "doctor",
          data: { findings },
          exit: code,
        }),
      );
    else for (const x of findings) console.log(`${x.level.padEnd(7)} ${x.check}: ${x.line}`);
    return code;
  }
  if (sub === "subscribe") {
    // Read-only GitHub events from the owner's webhook hub: its own script,
    // beside this one, so it needs no checkout (scripts/dev/gh-events.ts).
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "gh-events.ts"),
        ...rest,
        ...(json ? ["--json"] : []),
      ],
      { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    );
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
    return await child.exited;
  }
  const { repo } = findRepo(g);
  if (sub === "progress") return progress(g, rest, repo);
  if (!repo)
    fail(EXIT.notReady, "no Lianki checkout here: pass --repo <path> (or set LIANKI_REPO)");
  if (sub === "reply") {
    // reply [--polish <text>] [--id <id>] <reply text>
    let polishText: string | undefined;
    let polishId: string | undefined;
    const sayRest: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (a === "--polish") {
        polishText = rest[++i];
      } else if (a === "--id") {
        polishId = rest[++i];
      } else {
        sayRest.push(a);
      }
    }
    // If polish requested, do edit first
    if (polishText) {
      try {
        const editArgs = polishId ? [polishId, polishText] : ["--last", polishText];
        const editChild = Bun.spawnSync(
          [
            process.execPath,
            join(repo, "scripts", "dev", "eval.ts"),
            "edit",
            "--no-pair",
            ...editArgs,
          ],
          { cwd: repo, stderr: "pipe", stdout: "pipe" },
        );
        // eval.ts edit reports a refusal on stdout and still exits 0 ("not among
        // the owner's last N lines", polish off): say so; the reply still goes out.
        const said = `${editChild.stdout.toString()}${editChild.stderr.toString()}`.trim();
        if (editChild.exitCode !== 0 || /not among|refused|is off|error/i.test(said))
          console.error(
            `lianki-dev reply: polish not applied: ${said || `exit ${editChild.exitCode}`}`,
          );
      } catch (e) {
        console.error(`lianki-dev reply: polish not applied: ${(e as Error).message}`);
      }
    }
    // Run say with remaining args
    sub = "say";
    rest = sayRest;
  }
  if (sub === "lanes") {
    // The lanes manager (docs/lane-listen.md, "Every agent joins"): its own script.
    const child = Bun.spawn(
      [process.execPath, join(repo, "scripts", "dev", "lanes-manager.ts"), "--repo", repo, ...rest],
      { cwd: repo, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    );
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
    return await child.exited;
  }
  if (sub === "lane-listen") {
    // The lane's own listener (docs/lane-listen.md): its own script, its own token.
    const child = Bun.spawn(
      [
        process.execPath,
        join(repo, "scripts", "dev", "lane-listen.ts"),
        "--repo",
        repo,
        ...(g.lane ? ["--as", g.lane] : []),
        ...rest,
      ],
      { cwd: repo, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    );
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
    return await child.exited;
  }
  if (sub === "support") {
    const stdin =
      (rest[0] === "say" || rest[0] === "send") && rest.includes("-")
        ? await Bun.stdin.text()
        : undefined;
    const cmd = parseSupportArgs(rest, g, stdin);
    if (cmd instanceof Error)
      fail(EXIT.usage, `${cmd.message}\n${json ? "" : USAGE.support}`.trim());
    if (cmd.op === "history") return runSupportHistory(cmd, json);
    if (!g.pair) {
      const chatPath = grantFile(repo, ".debug-chat-token.json", "LIANKI_CHAT_TOKEN_FILE");
      const evalPath = grantFile(repo, ".debug-eval-token.json", "LIANKI_EVAL_TOKEN_FILE");
      const hasChat = existsSync(chatPath);
      const hasEval = existsSync(evalPath);
      const missingGrant = `no saved grant in ${dirname(chatPath)}: a human runs \`lianki-dev listen --pair\` once and the owner taps Allow; lanes never pair`;
      if (cmd.op === "connect" || cmd.op === "watch") {
        if (!hasChat) {
          fail(
            EXIT.notReady,
            hasEval
              ? `support ${cmd.op} needs a saved chat grant (.debug-chat-token.json), not an eval-only grant (eval.ts chat only loads the chat grant): a human runs \`lianki-dev listen --pair\` once and the owner taps Allow`
              : missingGrant,
          );
        }
      } else if (!hasChat && !hasEval) {
        fail(EXIT.notReady, missingGrant);
      }
    }
    if (cmd.op === "connect") return runSupportConnect(cmd, repo, g.pair);
    if (cmd.op === "watch") return runSupportWatch(cmd, repo, g.pair);
    return runEval(cmd.op, repo, cmd.evalArgv);
  }
  // A lane's own token in ~/.config/lianki/lanes/<lane>.token stands for LIANKI_TOKEN
  // (read here, never printed), so `say --as codex` posts with codex's token.
  if (
    !process.env.LIANKI_TOKEN &&
    g.lane &&
    !g.pair &&
    (sub === "say" || sub === "ask" || sub === "listen" || sub === "read")
  ) {
    const t = laneToken(g.lane);
    if (t.token) process.env.LIANKI_TOKEN = t.token;
  }
  // An ask names its node (required from a lane): the question, and with
  // --wait the answer, become notes on it (scripts/dev/ask-node.ts).
  let seen: ((out: string) => Promise<void>) | undefined;
  let askAt: string | undefined;
  if (sub === "ask") {
    const placed = askNode(rest, process.env, g.lane);
    if (placed instanceof Error) fail(EXIT.usage, `${placed.message}\n${USAGE.ask}`);
    rest = placed.rest;
    const node = placed.node;
    if (node) {
      askAt = node;
      const qs = askQuestions(rest).join(" / ");
      await noteOn(node, `ask: ${qs}`, g, repo, true);
      if (!rest.includes("--wait"))
        console.error(
          `ask: no --wait — the answer is not written on ${node}; note it there when you hear it`,
        );
      seen = async (out) => {
        const a = askAnswer(out);
        if (a) await noteOn(node, `answer: ${qs} → ${a}`, g, repo, false);
      };
    }
  }
  const stdin =
    (sub === "say" || sub === "edit") && rest.includes("-") ? await Bun.stdin.text() : undefined;
  // A lane token (LIANKI_TOKEN): say/ask/listen go through the public CLI's
  // `lianki chat`, in that token account's own thread, labelled with its name.
  // No grant, no pairing; without a token the grant path below is unchanged.
  if (process.env.LIANKI_TOKEN && !g.pair && (sub === "say" || sub === "ask" || sub === "listen"))
    return runChat(sub, repo, rest, stdin, seen);
  // read (a digest's raw lines, docs/lane-listen.md "Digest mode"): the token path only.
  if (sub === "read") {
    if (!process.env.LIANKI_TOKEN || g.pair)
      fail(
        EXIT.notReady,
        `read needs a lane token: --as <lane> with ~/.config/lianki/lanes/<lane>.token, or LIANKI_TOKEN`,
      );
    return runChat(sub, repo, rest);
  }
  const argv = evalArgv(sub, askAt ? [...rest, "--task-path", askAt] : rest, g, stdin);
  if (argv instanceof Error) fail(EXIT.usage, `${argv.message}\n${json ? "" : USAGE[sub]}`.trim());
  // Nothing to send with: say so before eval.ts opens a socket (lanes never pair).
  const f = await facts(g, rest, false);
  // serve with an eval token (LIANKI_TOKEN, docs/secrets-and-auth.md "Eval tokens")
  // needs no saved grant: eval.ts connects with the token.
  const evalToken = /^lk_[0-9a-f]{64}$/.test(process.env.LIANKI_TOKEN?.trim() ?? "");
  // voices --cloud asks no page: no grant needed. voices otherwise reads pages: eval.
  const cloudOnly = sub === "voices" && rest.includes("--cloud");
  const has =
    cloudOnly ||
    (sub === "serve" && evalToken) ||
    (sub === "serve" || sub === "voices" ? f.evalGrant : f.chatGrant || f.evalGrant);
  if (!g.pair && !has)
    fail(EXIT.notReady, doctorFindings(f).find((x) => x.check === "grant")!.line);
  return runEval(sub, repo, argv, seen);
}

main().then(
  (code) => process.exit(code),
  (e) => fail(EXIT.refused, (e as Error).message),
);
