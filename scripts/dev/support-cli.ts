/**
 * Pure argument parsing, argv builders, and target stream filtering for
 * `lianki-dev support` (scripts/dev/support.ts, docs/lianki-dev-cli.md):
 * a standardized developer-side support channel to connect to any user's
 * Li chat thread (by email or userId, or --all) using the owner's chat grant
 * and the `friend-chat-only` bridge. No I/O here; unit-tested in
 * unit/lianki-dev-cli.test.ts.
 */
import { type Global, labelText } from "./lianki-dev-cli";

export const SUPPORT_OPS = ["connect", "watch", "history", "say", "send", "ask"] as const;
export type SupportOp = (typeof SUPPORT_OPS)[number];

export type SupportConnect = {
  op: "connect";
  /** Target user email or userId; omitted when `all` is true. */
  target?: string;
  all: boolean;
  deliver?: string;
  cwd?: string;
  aiOff: boolean;
  dryRun: boolean;
};

export type SupportWatch = {
  op: "watch";
  target?: string;
  all: boolean;
};

export type SupportHistory = {
  op: "history";
  target: string;
  limit: number;
};

export type SupportEval = {
  op: "say" | "ask";
  target: string;
  evalArgv: string[];
};

export type SupportCmd = SupportConnect | SupportWatch | SupportHistory | SupportEval;

export const SUPPORT_USAGE = `usage: lianki-dev support history <email|userId> [--limit N]
       lianki-dev support connect (<email|userId> | --all) [--deliver <target>] [--cwd <dir>] [--ai off] [--dry-run]
       lianki-dev support say <email|userId> [--quiet] [--voice <id>] "text" | -
       lianki-dev support ask <email|userId> --q "question" --opt "a" --opt "b" [--multi] [--wait] [--timeout <s>]
  Developer-side support channel for any user's Li chat thread.
  history  reads recent messages from production D1 chat_line via wrangler (no grant needed).
  connect  streams eval.ts chat into lianki chat bridge (--reply-transport grant,
           authority: friend-chat-only). Matches by email or userId, or --all.
           Without --deliver/--cwd, defaults to --dry-run (prints handoff JSON).
  say/ask  posts to that user's thread, labelled 【<lane>】 (or 【Support】).`;

/** Validate a user/friend target (email or userId, never "owner" or a /node path). */
export function supportTarget(raw: string | undefined): string | Error {
  const v = raw?.trim() ?? "";
  if (!v || v.startsWith("-")) return new Error("support needs a user <email|userId>");
  if (v === "owner" || v.startsWith("/"))
    return new Error(`support targets a user thread, not "${v}" (use lianki-dev say/ask instead)`);
  return v;
}

const SAY_VALUED = new Set(["--voice", "--label"]);

/** Parse `lianki-dev support <op> ...` into a runnable command or usage Error. */
export function parseSupportArgs(rest: string[], g: Global, stdin?: string): SupportCmd | Error {
  const op = rest[0] as SupportOp | undefined;
  if (!op || !(SUPPORT_OPS as readonly string[]).includes(op))
    return new Error(`support: expected one of ${SUPPORT_OPS.join(" | ")}`);
  const args = rest.slice(1);
  const pair = g.pair ? [] : ["--no-pair"];
  const label = g.lane ?? "Support";

  if (op === "connect") {
    let target: string | undefined;
    let all = false;
    let deliver: string | undefined;
    let cwd: string | undefined;
    let aiOff = false;
    let dryRun = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--all") all = true;
      else if (a === "--dry-run") dryRun = true;
      else if (a === "--deliver") {
        deliver = args[++i];
        if (!deliver) return new Error("support connect: --deliver needs a value");
      } else if (a === "--cwd") {
        cwd = args[++i];
        if (!cwd) return new Error("support connect: --cwd needs a value");
      } else if (a === "--ai") {
        const v = args[++i];
        if (v !== "off") return new Error('support connect: --ai only accepts "off"');
        aiOff = true;
      } else if (a.startsWith("-")) return new Error(`support connect: unknown flag ${a}`);
      else if (target === undefined) {
        const t = supportTarget(a);
        if (t instanceof Error) return t;
        target = t;
      } else return new Error(`support connect: unexpected argument ${a}`);
    }
    if (all && target) return new Error("support connect: use either <email|userId> or --all");
    if (!all && !target) return new Error("support connect needs <email|userId> or --all");
    if (!deliver && !cwd) dryRun = true;
    return { op: "connect", ...(target ? { target } : {}), all, deliver, cwd, aiOff, dryRun };
  }

  if (op === "watch") {
    let target: string | undefined;
    let all = false;
    for (const a of args) {
      if (a === "--all") all = true;
      else if (a.startsWith("-")) return new Error(`support watch: unknown flag ${a}`);
      else if (target === undefined) {
        const t = supportTarget(a);
        if (t instanceof Error) return t;
        target = t;
      } else return new Error(`support watch: unexpected argument ${a}`);
    }
    if (all && target) return new Error("support watch: use either <email|userId> or --all");
    if (!all && !target) return new Error("support watch needs <email|userId> or --all");
    return { op: "watch", ...(target ? { target } : {}), all };
  }

  const target = supportTarget(args[0]);
  if (target instanceof Error) return target;
  const tail = args.slice(1);

  if (op === "history") {
    let limit = 30;
    for (let i = 0; i < tail.length; i++) {
      const a = tail[i]!;
      if (a === "--limit" || a === "-n") {
        const raw = tail[++i];
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 200)
          return new Error("support history: --limit must be an integer 1..200");
        limit = n;
      } else return new Error(`support history: unknown argument ${a}`);
    }
    return { op: "history", target, limit };
  }

  if (op === "say" || op === "send") {
    const flags: string[] = [];
    let text: string | undefined;
    for (let i = 0; i < tail.length; i++) {
      const a = tail[i]!;
      if (a === "--") {
        text = tail.slice(i + 1).join(" ");
        break;
      }
      if (SAY_VALUED.has(a)) {
        const v = tail[++i];
        if (v === undefined) return new Error(`support say: ${a} needs a value`);
        flags.push(a, v);
      } else if (a === "--quiet" || a === "--loud") flags.push(a);
      else if (a.startsWith("--")) return new Error(`support say: unknown flag ${a}`);
      else if (text === undefined) text = a === "-" ? (stdin ?? "") : a;
      else return new Error(`support say takes one text (quote it): ${a}`);
    }
    const body = (text ?? "").trim();
    if (!body) return new Error("support say needs a text (or - for stdin)");
    return {
      op: "say",
      target,
      evalArgv: ["say", "--to", target, ...flags, labelText(body, label), ...pair],
    };
  }

  // op === "ask"
  const out = tail.map((a, i) => (tail[i - 1] === "--q" ? labelText(a, label) : a));
  if (!out.includes("--q") || !out.includes("--opt"))
    return new Error('support ask needs --q "question" and at least one --opt');
  return {
    op: "ask",
    target,
    evalArgv: ["ask", "--to", target, ...out, ...pair],
  };
}

/** Build the read-only D1 SQL query for `support history`. */
export function supportHistorySql(target: string, limit: number): string {
  const safe = target.trim().replaceAll("'", "''");
  const where = safe.includes("@")
    ? `lower(u.email) = '${safe.toLowerCase()}'`
    : `c.user_id = '${safe}'`;
  return (
    "SELECT c.id, c.sender, c.lane, c.text, c.at_ms, " +
    "datetime(c.at_ms/1000, 'unixepoch', '+9 hours') AS jst " +
    `FROM chat_line c JOIN user u ON u.id = c.user_id WHERE ${where} ` +
    `ORDER BY c.at_ms DESC LIMIT ${limit};`
  );
}

/** Build the `packages/lianki-cli/lianki.mjs` argv for `support connect`. */
export function supportBridgeArgv(cmd: SupportConnect, repo: string): string[] {
  const argv = [
    "chat",
    "bridge",
    "--stdin",
    "--friends",
    "--reply-transport",
    "grant",
    "--grant-repo",
    repo,
  ];
  if (cmd.aiOff) argv.push("--ai", "off");
  if (cmd.dryRun) argv.push("--dry-run");
  else {
    argv.push("--deliver", cmd.deliver ?? ".");
    if (cmd.cwd) argv.push("--cwd", cmd.cwd);
  }
  return argv;
}

/**
 * Filter an `eval.ts chat` NDJSON event stream to a single user (matched by
 * email or userId), remembering the resolved thread id once seen so follow-up
 * events that omit `email` still pass through. Never passes owner events.
 */
export function createTargetFilter(target: string | undefined) {
  const want = target?.trim().toLowerCase();
  const isEmail = want?.includes("@") ?? false;
  let resolvedThread: string | undefined = want && !isEmail ? target!.trim() : undefined;

  return (event: Record<string, unknown>): boolean => {
    const thread = typeof event.thread === "string" ? event.thread : undefined;
    if (thread === "owner") return false;
    if (!want) return Boolean(thread);
    const email = typeof event.email === "string" ? event.email.trim().toLowerCase() : undefined;
    if (isEmail && email === want) {
      if (thread) resolvedThread = thread;
      return true;
    }
    if (resolvedThread && thread === resolvedThread) return true;
    return false;
  };
}
