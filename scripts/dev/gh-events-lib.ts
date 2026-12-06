/**
 * `lianki-dev subscribe`: GitHub events from the owner's webhook hub
 * (webhooks.snomiao.dev, the `webhooks` Worker in snomiao/infra; being
 * published as `ghwh`, snomiao/github-webhooks). The hub checks GitHub's
 * signature, keeps the last 1000 events in a Durable Object and serves them on
 * a WebSocket. This is a read-only client of that stream, so any number can run
 * next to pr-watch. Pure parts here, the socket in gh-events.ts.
 *
 * Protocol (infra's answer of 2026-12-04):
 * - first frame {"since": N, "all": true} → public repos, every kind, no key;
 *   add "auth": KEY → private repos too. Without "all" a hub sends only the
 *   classic kinds (pr, issue, ping), which is all the hub sent before.
 * - frames {"type":"event","seq","event"} and {"type":"hello","last","more"}.
 *   A replay stops at 500 events; `more: true` says reconnect from the last seq
 *   seen. A hub from before that change sends no `more` — then a full page of
 *   500 means the same thing.
 * - replay and push are filtered per client, so seqs skip; `last` can be above
 *   the newest event this client sees, and `last < since` means a reset hub.
 * - hello's `first` is the oldest seq the hub still keeps: `since < first - 1`
 *   is a real gap (events dropped before this client read them).
 */

/** Hub events: the classic kinds plus what the 2026-12 hub added. */
export type HubEvent = {
  kind: "pr" | "issue" | "comment" | "review" | "check" | "push" | "ping";
  action: string;
  repo: string;
  private?: boolean;
  sender?: string;
  number?: number;
  title?: string;
  url?: string;
  author?: string;
  // pr
  draft?: boolean;
  merged?: boolean;
  base?: string;
  head?: string;
  sha?: string;
  label?: string;
  // issue
  reason?: string;
  // comment / review
  on?: "issue" | "pr";
  path?: string;
  state?: string;
  body?: string;
  // check
  source?: "check_suite" | "workflow_run";
  name?: string;
  conclusion?: string;
  branch?: string;
  prs?: number[];
  // push
  commits?: number;
  message?: string;
  forced?: boolean;
  // ping
  hookId?: number;
};

type Kind = HubEvent["kind"];

const CONCLUSIONS = [
  "success",
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "neutral",
  "skipped",
  "stale",
  "startup_failure",
];

/**
 * GitHub's event names → the hub's kinds. `actions` are what can follow the
 * dot; `classic` lists what a hub sends without "all" (and all a pre-2026-12
 * hub sends at all).
 */
const EVENTS: Record<
  string,
  { kind: Kind; actions: string[]; classic?: string[]; test?: (ev: HubEvent) => boolean }
> = {
  pull_request: {
    kind: "pr",
    actions: [
      "opened",
      "reopened",
      "ready_for_review",
      "converted_to_draft",
      "closed",
      "merged",
      "synchronize",
      "labeled",
      "unlabeled",
    ],
    classic: ["opened", "reopened", "ready_for_review", "converted_to_draft", "closed", "merged"],
  },
  issues: {
    kind: "issue",
    actions: ["opened", "reopened", "closed", "labeled", "unlabeled"],
    classic: ["opened", "reopened", "closed"],
  },
  issue_comment: { kind: "comment", actions: ["created"], test: (ev) => !ev.path },
  pull_request_review_comment: { kind: "comment", actions: ["created"], test: (ev) => !!ev.path },
  pull_request_review: {
    kind: "review",
    actions: ["submitted", "approved", "changes_requested", "commented"],
  },
  check_suite: {
    kind: "check",
    actions: ["completed", ...CONCLUSIONS],
    test: (ev) => ev.source === "check_suite",
  },
  workflow_run: {
    kind: "check",
    actions: ["completed", ...CONCLUSIONS],
    test: (ev) => ev.source === "workflow_run",
  },
  push: { kind: "push", actions: ["pushed"] },
  ping: { kind: "ping", actions: [], classic: [] },
};

/** One `event[.action]` filter. */
export type EventFilter = { event: string; action?: string };

export function parseEventFilter(spec: string): EventFilter | Error {
  const [event = "", action, ...extra] = spec.split(".");
  const known = EVENTS[event];
  if (!known || extra.length)
    return new Error(`unknown event "${spec}": known are ${Object.keys(EVENTS).join(", ")}`);
  if (action === undefined || action === "*") return { event };
  if (!known.actions.includes(action))
    return new Error(
      `"${event}.${action}" never arrives: try ${event}.{${known.actions.join(",")}}`,
    );
  return { event, action };
}

/** True when a filter can only be met by a kind or action the pre-2026-12 hub drops. */
export function needsNewHub(f: EventFilter): boolean {
  const classic = EVENTS[f.event]!.classic;
  if (!classic) return true;
  return f.action !== undefined && !classic.includes(f.action);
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

function actionMatches(f: EventFilter, ev: HubEvent): boolean {
  const a = f.action;
  if (!a) return true;
  if (ev.kind === "pr" && a === "merged") return ev.action === "closed" && !!ev.merged;
  if (ev.kind === "review" && a !== "submitted") return ev.state === a;
  if (ev.kind === "check" && a !== "completed") return ev.conclusion === a;
  return ev.action === a;
}

export function matches(ev: HubEvent, f: Filter): boolean {
  if (f.repos.length && !f.repos.some((p) => repoMatches(p, ev.repo))) return false;
  if (f.number !== undefined) {
    const on = ev.kind === "check" ? (ev.prs ?? []).includes(f.number) : ev.number === f.number;
    if (!on) return false;
  }
  if (!f.events.length) return ev.kind !== "ping";
  return f.events.some((e) => {
    const def = EVENTS[e.event]!;
    return def.kind === ev.kind && (!def.test || def.test(ev)) && actionMatches(e, ev);
  });
}

/** Control characters out, so a title or a server reason cannot forge lines or colours. */
export const clean = (s: unknown): string =>
  String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

/** One line a person or an agent reads at a glance. */
export function formatLine(seq: number, ev: HubEvent): string {
  const at = `${ev.repo}${ev.number !== undefined ? `#${ev.number}` : ""}`;
  const by = ev.author ? ` by ${ev.author}` : "";
  const title = ev.title ? ` "${ev.title}"` : "";
  let what: string;
  switch (ev.kind) {
    case "ping":
      return clean(`[${seq}] ping ${ev.repo} (hook ${ev.hookId})`);
    case "check":
      return clean(
        `[${seq}] check ${ev.conclusion} ${ev.repo}${ev.prs?.length ? ` #${ev.prs.join(",#")}` : ""} "${ev.name}" (${ev.source}) ${ev.branch ?? ""}@${(ev.sha ?? "").slice(0, 8)} ${ev.url ?? ""}`,
      );
    case "push":
      return clean(
        `[${seq}] push ${ev.repo} ${ev.branch} ${ev.commits ?? "?"} commit(s)${ev.forced ? " FORCED" : ""} "${ev.message ?? ""}" by ${ev.author ?? ev.sender} ${ev.url ?? ""}`,
      );
    case "pr":
      what =
        ev.action === "closed"
          ? ev.merged
            ? "pr merged"
            : "pr closed"
          : `pr ${ev.action}${ev.draft && ev.action === "opened" ? " (draft)" : ""}${ev.label ? ` [${ev.label}]` : ""}`;
      break;
    case "issue":
      what = `issue ${ev.action}${ev.action === "closed" && ev.reason && ev.reason !== "completed" ? ` (${ev.reason})` : ""}${ev.label ? ` [${ev.label}]` : ""}`;
      break;
    case "review":
      what = `review ${ev.state ?? ev.action}`;
      break;
    default:
      what = `comment${ev.path ? ` on ${ev.path}` : ""}`;
  }
  return clean(`[${seq}] ${what} ${at}${title}${by} ${ev.url ?? ""}`);
}

/* ── The stream, as a state machine the socket drives ─────────────────────── */

/** Size of one replay page; a pre-2026-12 hub signals "more" only by filling it. */
export const REPLAY_PAGE = 500;

export type StreamState = {
  /** Last seq handled; null = no --since and not live yet (start at the hub's newest). */
  cursor: number | null;
  /** Events replayed on this connection before its hello. */
  replayed: number;
  /** Seen a hello on this connection. */
  live: boolean;
  /** Whether the hub sends `more` (the 2026-12 hub); null until the first hello. */
  newHub: boolean | null;
  /** The `since` this connection asked with; null when it asked for no replay. */
  asked: number | null;
};

export const initialState = (since?: number): StreamState => ({
  cursor: since ?? null,
  replayed: 0,
  live: false,
  newHub: null,
  asked: null,
});

/** The first frame: no replay when there is no cursor yet. */
export function helloFrame(st: StreamState, key: string | undefined): string {
  st.asked = st.cursor;
  const since = st.cursor ?? Number.MAX_SAFE_INTEGER;
  return JSON.stringify(key ? { since, all: true, auth: key } : { since, all: true });
}

export type Step =
  | { do: "emit"; seq: number; event: HubEvent }
  | { do: "skip" }
  | { do: "next-page"; gap?: Gap } // reconnect now from the cursor: the replay was cut at a page
  | { do: "live"; last: number; reset: boolean; gap?: Gap };

/** Events after `since` the hub no longer keeps: seqs from..to were dropped. */
export type Gap = { from: number; to: number };

/** Feed one parsed frame; returns what the socket should do. Mutates `st`. */
export function onFrame(
  st: StreamState,
  f: {
    type?: string;
    seq?: number;
    last?: number;
    first?: number;
    more?: boolean;
    event?: HubEvent;
  },
): Step {
  if (f.type === "event" && typeof f.seq === "number" && f.event) {
    if (!st.live) st.replayed++;
    if (st.cursor !== null && f.seq <= st.cursor) return { do: "skip" }; // overlap after a reconnect
    st.cursor = f.seq;
    return { do: "emit", seq: f.seq, event: f.event };
  }
  if (f.type === "hello" && typeof f.last === "number") {
    st.newHub = typeof f.more === "boolean";
    // `first` is the oldest seq the hub keeps. hello comes after the replay, so
    // compare it with the `since` this connection asked with, not the cursor.
    const gap =
      st.asked !== null && typeof f.first === "number" && f.first > 0 && st.asked < f.first - 1
        ? { from: st.asked + 1, to: f.first - 1 }
        : undefined;
    const more = st.newHub ? !!f.more : st.replayed >= REPLAY_PAGE;
    if (more) return gap ? { do: "next-page", gap } : { do: "next-page" };
    st.live = true;
    // The hub is behind the cursor: its log was reset. Start at its newest,
    // not at 0, so history is not re-delivered as new.
    const reset = st.cursor !== null && f.last < st.cursor;
    st.cursor = st.cursor === null || reset ? f.last : Math.max(st.cursor, f.last);
    return gap ? { do: "live", last: f.last, reset, gap } : { do: "live", last: f.last, reset };
  }
  return { do: "skip" };
}

/** A new connection: the cursor survives, the per-connection counters do not. */
export function onReconnect(st: StreamState): void {
  st.replayed = 0;
  st.live = false;
}

/* ── Arguments ─────────────────────────────────────────────────────────────── */

export type SubscribeArgs = {
  filter: Filter;
  once: boolean;
  since?: number; // replay from this seq; default: only new events
  timeoutSec?: number;
  json: boolean;
};

export const SUBSCRIBE_USAGE = `usage: lianki-dev subscribe [event[.action] …] [--gh-repo owner/name|owner/*|all] [--pr N]
                               [--since <seq>] [--once] [--timeout <sec>] [--json]
  GitHub events from webhooks.snomiao.dev (the owner's hub, snomiao/infra), one
  line each; reconnects by itself and resumes where it left off. Read-only.
  Events (GitHub's names):
    pull_request[.opened|reopened|ready_for_review|converted_to_draft|closed|merged|synchronize|labeled|unlabeled]
    issues[.opened|reopened|closed|labeled|unlabeled]
    pull_request_review[.submitted|approved|changes_requested|commented]
    issue_comment[.created]  pull_request_review_comment[.created]
    workflow_run[.completed|success|failure|cancelled|…]  check_suite[.…]  push  ping
  None given: every kind but ping. Public repos need no key; a key adds private ones.
  CI, reviews, comments, pushes and labels need the 2026-12 hub (it warns if absent).
  --gh-repo  default snolab/lianki; repeatable; "all" for every hooked repo
  --pr N     only that PR or issue (a check: a run for that PR)
  --since    replay what the hub still keeps after <seq> (0 = all of it)
  --once     exit after the first match; with --timeout, exit 124 if none came
  --json     one JSON line {"seq",…event} per match
  URL: $WEBHOOKS_STREAM_URL (default wss://webhooks.snomiao.dev/github/stream).
  Key (optional), only for that default hub: $WEBHOOKS_STREAM_KEY, else STREAM_KEY
  in ~/.config/infra/webhooks.env. Any other URL starts keyless; give it its own
  key in $WEBHOOKS_CUSTOM_STREAM_KEY.
  Claude Code: run it under Monitor, e.g.
    lianki-dev subscribe pull_request.merged pull_request.closed --pr 1193 --once
    lianki-dev subscribe workflow_run.completed --pr 1193 --once
exit: 0 ok · 1 usage · 2 the hub wants a key and none is set · 4 network · 5 refused (bad stream key) · 124 --timeout passed`;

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

/** The owner's hub: the one destination the default stream key is for. */
export const CANONICAL_STREAM_URL = "wss://webhooks.snomiao.dev/github/stream";

/** Exactly the owner's hub over TLS: scheme, host, default port and path; no userinfo. */
export function isCanonicalStream(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "wss:" &&
    u.host === "webhooks.snomiao.dev" &&
    u.pathname === "/github/stream" &&
    !u.username &&
    !u.password
  );
}

/**
 * Which stream and which key the first frame carries. Pure: the default key
 * (WEBHOOKS_STREAM_KEY, else infra's webhooks.env, read only through
 * `readDefaultFileKey`) goes to the canonical hub and nowhere else, so pointing
 * WEBHOOKS_STREAM_URL elsewhere can never hand it to another server. A custom
 * destination starts keyless and takes only WEBHOOKS_CUSTOM_STREAM_KEY.
 */
export function selectStreamCredential(
  env: Record<string, string | undefined>,
  readDefaultFileKey: () => string | undefined,
): { url: string; key: string | undefined; canonical: boolean } {
  const url = env.WEBHOOKS_STREAM_URL || CANONICAL_STREAM_URL;
  if (isCanonicalStream(url))
    return { url, key: env.WEBHOOKS_STREAM_KEY || readDefaultFileKey(), canonical: true };
  return { url, key: env.WEBHOOKS_CUSTOM_STREAM_KEY || undefined, canonical: false };
}

/** Reconnect delay: 1 s doubling to 30 s. */
export const backoffMs = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);
