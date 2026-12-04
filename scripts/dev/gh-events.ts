#!/usr/bin/env bun
/**
 * `lianki-dev subscribe`: holds the webhooks.snomiao.dev stream and prints the
 * GitHub events that match. Parsing, matching and the line format are in
 * gh-events-lib.ts; this file is only the socket.
 *
 * Protocol (snomiao/infra webhooks/src/index.ts): first frame
 * {"auth": STREAM_KEY, "since": <seq>}; the hub replays newer events, sends
 * {"type":"hello","last":N}, then pushes {"type":"event","seq","event"}. A bad
 * key closes with 4001. It answers the text "ping" with "pong".
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  SUBSCRIBE_USAGE,
  backoffMs,
  formatLine,
  keyFromEnvFile,
  matches,
  parseSubscribeArgs,
  type HubEvent,
  type SubscribeArgs,
} from "./gh-events-lib";

const EXIT = { ok: 0, usage: 1, notReady: 2, network: 4, refused: 5, timeout: 124 } as const;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(SUBSCRIBE_USAGE);
  process.exit(EXIT.ok);
}
const parsed = parseSubscribeArgs(argv);
if (parsed instanceof Error) {
  console.error(`subscribe: ${parsed.message}\n${SUBSCRIBE_USAGE}`);
  process.exit(EXIT.usage);
}
const args: SubscribeArgs = parsed;

function streamKey(): string | undefined {
  if (process.env.WEBHOOKS_STREAM_KEY) return process.env.WEBHOOKS_STREAM_KEY;
  const file = join(homedir(), ".config", "infra", "webhooks.env");
  return existsSync(file) ? keyFromEnvFile(readFileSync(file, "utf8")) : undefined;
}
const key = streamKey();
if (!key) {
  console.error(
    "subscribe: no stream key: set WEBHOOKS_STREAM_KEY, or STREAM_KEY in ~/.config/infra/webhooks.env",
  );
  process.exit(EXIT.notReady);
}
const url = process.env.WEBHOOKS_STREAM_URL || "wss://webhooks.snomiao.dev/github/stream";

// Without --since, start at the hub's newest event: replay is opt-in, so a
// fresh `--once` waits for something new rather than matching history.
let cursor: number | null = args.since ?? null;
let attempt = 0;

if (args.timeoutSec)
  setTimeout(() => {
    console.error(`subscribe: nothing matched within ${args.timeoutSec}s`);
    process.exit(EXIT.timeout);
  }, args.timeoutSec * 1000);

function connect(): void {
  const ws = new WebSocket(url);
  let keepalive: ReturnType<typeof setInterval> | undefined;
  // A cursor of null asks for no replay: since = a seq far ahead, then the
  // hello's `last` becomes the cursor.
  ws.onopen = () => {
    ws.send(JSON.stringify({ auth: key, since: cursor ?? Number.MAX_SAFE_INTEGER }));
    keepalive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
  };
  ws.onmessage = (m) => {
    const text = String(m.data);
    if (text === "pong") return;
    let f: { type?: string; seq?: number; last?: number; event?: HubEvent };
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (f.type === "hello") {
      attempt = 0;
      if (cursor === null) cursor = f.last ?? 0;
      console.error(`subscribe: connected (hub at ${f.last}, from ${cursor})`);
      return;
    }
    if (f.type !== "event" || typeof f.seq !== "number" || !f.event) return;
    if (cursor !== null && f.seq <= cursor) return; // replay overlap after a reconnect
    cursor = f.seq;
    if (!matches(f.event, args.filter)) return;
    console.log(
      args.json ? JSON.stringify({ seq: f.seq, ...f.event }) : formatLine(f.seq, f.event),
    );
    if (args.once) process.exit(EXIT.ok);
  };
  ws.onclose = (e) => {
    clearInterval(keepalive);
    if (e.code === 4001) {
      console.error(`subscribe: the hub refused the stream key (${e.reason || "unauthorized"})`);
      process.exit(EXIT.refused);
    }
    const wait = backoffMs(attempt++);
    if (attempt > 20) {
      console.error(`subscribe: gave up after ${attempt - 1} reconnects`);
      process.exit(EXIT.network);
    }
    console.error(`subscribe: stream closed (${e.code}); reconnecting in ${wait / 1000}s`);
    setTimeout(connect, wait);
  };
  ws.onerror = () => {
    /* onclose follows and reconnects */
  };
}

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => process.exit(EXIT.ok));
connect();
