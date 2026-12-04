/**
 * `lianki-dev subscribe`: GitHub events from the owner's webhook hub
 * (webhooks.snomiao.dev, the `webhooks` Worker in snomiao/infra). The hub
 * checks GitHub's signature, keeps the last 1000 events in a Durable Object and
 * serves them on a WebSocket; this is a read-only client of that stream, so any
 * number can run next to pr-watch. Pure parts here, the socket in gh-events.ts.
 *
 * The hub keeps only what it summarizes (snomiao/infra webhooks/src/github.ts):
 * pull_request opened / reopened / ready_for_review / converted_to_draft /
 * closed, issues opened / reopened / closed, and ping. CI, reviews and comments
 * are dropped there, so a filter naming them is refused here rather than left
 * to wait forever.
 */

export type HubEvent =
  | {
      kind: "pr";
      action: string;
      repo: string;
      number: number;
      title: string;
      url: string;
      author: string;
      draft: boolean;
      merged: boolean;
      base: string;
      head: string;
    }
  | {
      kind: "issue";
      action: string;
      repo: string;
      number: number;
      title: string;
      url: string;
      author: string;
      reason: string;
    }
  | { kind: "ping"; repo: string; hookId: number };

/** GitHub's event names → the hub's kinds, and the actions the hub keeps for each. */
const EVENTS: Record<string, { kind: HubEvent["kind"]; actions: string[] }> = {
  pull_request: {
    kind: "pr",
    actions: ["opened", "reopened", "ready_for_review", "converted_to_draft", "closed", "merged"],
  },
  issues: { kind: "issue", actions: ["opened", "reopened", "closed"] },
  ping: { kind: "ping", actions: [] },
};

/** One `event[.action]` filter. `merged` is closed-and-merged, as people say it. */
export type EventFilter = { kind: HubEvent["kind"]; action?: string };

export function parseEventFilter(spec: string): EventFilter | Error {
  const [event = "", action, ...extra] = spec.split(".");
  const known = EVENTS[event];
  if (!known || extra.length)
    return new Error(
      `unknown event "${spec}": the hub carries ${Object.keys(EVENTS).join(", ")} (CI, reviews and comments are not kept by webhooks.snomiao.dev)`,
    );
  if (action === undefined || action === "*") return { kind: known.kind };
  if (!known.actions.includes(action))
    return new Error(
      `"${event}.${action}" never arrives: the hub keeps ${event}.{${known.actions.join(",")}}`,
    );
  return { kind: known.kind, action };
}

export type Filter = {
  events: EventFilter[]; // empty: every kind except ping
  repos: string[]; // owner/name or owner/*; empty: every repo
  number?: number; // --pr / --issue N
};

function repoMatches(pattern: string, repo: string): boolean {
  const p = pattern.toLowerCase();
  const r = repo.toLowerCase();
  return p.endsWith("/*") ? r.startsWith(p.slice(0, -1)) : p === r;
}

export function matches(ev: HubEvent, f: Filter): boolean {
  if (f.repos.length && !f.repos.some((p) => repoMatches(p, ev.repo))) return false;
  if (f.number !== undefined && (ev.kind === "ping" || ev.number !== f.number)) return false;
  if (!f.events.length) return ev.kind !== "ping";
  return f.events.some((e) => {
    if (e.kind !== ev.kind) return false;
    if (!e.action || ev.kind === "ping") return true;
    if (e.action === "merged") return ev.kind === "pr" && ev.action === "closed" && ev.merged;
    return ev.action === e.action;
  });
}

/** One line a person or an agent reads at a glance. */
export function formatLine(seq: number, ev: HubEvent): string {
  if (ev.kind === "ping") return `[${seq}] ping ${ev.repo} (hook ${ev.hookId})`;
  const what =
    ev.kind === "pr"
      ? ev.action === "closed"
        ? ev.merged
          ? "pr merged"
          : "pr closed"
        : `pr ${ev.action}${ev.draft && ev.action === "opened" ? " (draft)" : ""}`
      : `issue ${ev.action}${ev.action === "closed" && ev.reason && ev.reason !== "completed" ? ` (${ev.reason})` : ""}`;
  return `[${seq}] ${what} ${ev.repo}#${ev.number} "${ev.title}" by ${ev.author} ${ev.url}`;
}

export type SubscribeArgs = {
  filter: Filter;
  once: boolean;
  since?: number; // replay from this seq; default: only new events
  timeoutSec?: number;
  json: boolean;
};

export const SUBSCRIBE_USAGE = `usage: lianki-dev subscribe [event[.action] …] [--gh-repo owner/name|owner/*|all] [--pr N]
                               [--since <seq>] [--once] [--timeout <sec>] [--json]
  GitHub events from webhooks.snomiao.dev (the owner's hub, snomiao/infra),
  one line each; reconnects by itself and resumes where it left off. Read-only.
  Events: pull_request[.opened|reopened|ready_for_review|converted_to_draft|closed|merged],
  issues[.opened|reopened|closed], ping. None given: every PR and issue event.
  The hub keeps nothing else (no CI, reviews or comments).
  --gh-repo  default snolab/lianki; repeatable; "all" for every hooked repo
  --pr N     only that PR or issue number
  --since    replay what the hub still keeps after <seq> (0 = all of it)
  --once     exit after the first match; with --timeout, exit 124 if none came
  --json     one JSON line {"seq",…event} per match
  Key: $WEBHOOKS_STREAM_KEY, else STREAM_KEY in ~/.config/infra/webhooks.env.
  URL: $WEBHOOKS_STREAM_URL (default wss://webhooks.snomiao.dev/github/stream).
  Claude Code: run it under Monitor, e.g.
    lianki-dev subscribe pull_request.merged --pr 1193 --once
exit: 0 ok · 1 usage · 2 no stream key · 4 network · 5 refused (bad stream key) · 124 --timeout passed`;

export function parseSubscribeArgs(argv: string[]): SubscribeArgs | Error {
  const events: EventFilter[] = [];
  const repos: string[] = [];
  let allRepos = false;
  let number: number | undefined;
  let since: number | undefined;
  let timeoutSec: number | undefined;
  let once = false;
  let json = false;
  const int = (flag: string, v: string | undefined, min: number): number | Error => {
    const n = Number(v);
    return v !== undefined && Number.isInteger(n) && n >= min
      ? n
      : new Error(`${flag} wants a whole number ≥ ${min}`);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--once") once = true;
    else if (a === "--json") json = true;
    else if (a === "--gh-repo") {
      const v = argv[++i];
      if (!v) return new Error("--gh-repo wants owner/name, owner/* or all");
      if (v === "all") allRepos = true;
      else if (!/^[\w.-]+\/(\*|[\w.-]+)$/.test(v))
        return new Error(`--gh-repo "${v}": want owner/name, owner/* or all`);
      else repos.push(v);
    } else if (a === "--pr" || a === "--issue") {
      const n = int(a, argv[++i], 1);
      if (n instanceof Error) return n;
      number = n;
    } else if (a === "--since") {
      const n = int(a, argv[++i], 0);
      if (n instanceof Error) return n;
      since = n;
    } else if (a === "--timeout") {
      const n = int(a, argv[++i], 1);
      if (n instanceof Error) return n;
      timeoutSec = n;
    } else if (a.startsWith("-")) return new Error(`unknown option ${a}`);
    else {
      const e = parseEventFilter(a);
      if (e instanceof Error) return e;
      events.push(e);
    }
  }
  return {
    filter: {
      events,
      repos: allRepos ? [] : repos.length ? repos : ["snolab/lianki"],
      number,
    },
    once,
    since,
    timeoutSec,
    json,
  };
}

/** STREAM_KEY from a dotenv-style file (infra's webhooks.env); never printed. */
export function keyFromEnvFile(text: string): string | undefined {
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?STREAM_KEY\s*=\s*(.*)$/.exec(line);
    if (m) return m[1]!.trim().replace(/^(['"])(.*)\1$/, "$2") || undefined;
  }
  return undefined;
}

/** Reconnect delay: 1 s doubling to 30 s. */
export const backoffMs = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);
