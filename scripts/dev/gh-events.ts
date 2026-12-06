#!/usr/bin/env bun
/**
 * `lianki-dev subscribe`: holds the webhooks.snomiao.dev stream and prints the
 * GitHub events that match. The protocol, paging and cursor rules live in
 * gh-events-lib.ts (onFrame); this file is only the socket.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  SUBSCRIBE_USAGE,
  backoffMs,
  clean,
  formatLine,
  helloFrame,
  initialState,
  keyFromEnvFile,
  matches,
  needsNewHub,
  onFrame,
  onReconnect,
  parseSubscribeArgs,
  selectStreamCredential,
  type SubscribeArgs,
} from "./gh-events-lib";

const EXIT = { ok: 0, usage: 1, notReady: 2, network: 4, refused: 5, timeout: 124 } as const;
const say = (s: string) => console.error(`subscribe: ${clean(s)}`);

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

/** Optional: public repos stream without one. Bound to its destination; never printed. */
const { url, key, canonical } = selectStreamCredential(process.env, () => {
  const file = join(homedir(), ".config", "infra", "webhooks.env");
  return existsSync(file) ? keyFromEnvFile(readFileSync(file, "utf8")) : undefined;
});
const st = initialState(args.since);
const newKinds = args.filter.events
  .filter(needsNewHub)
  .map((e) => e.event + (e.action ? `.${e.action}` : ""));
let attempt = 0;
let warnedOldHub = false;

if (args.timeoutSec)
  setTimeout(() => {
    say(`nothing matched within ${args.timeoutSec}s`);
    process.exit(EXIT.timeout);
  }, args.timeoutSec * 1000);

function connect(): void {
  onReconnect(st);
  const ws = new WebSocket(url);
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let nextPage = false;
  ws.onopen = () => {
    ws.send(helloFrame(st, key));
    keepalive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
  };
  ws.onmessage = (m) => {
    const text = String(m.data);
    if (text === "pong") return;
    let f: Parameters<typeof onFrame>[1];
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    const step = onFrame(st, f);
    if (step.do === "emit") {
      if (!matches(step.event, args.filter)) return;
      console.log(
        args.json
          ? JSON.stringify({ seq: step.seq, ...step.event })
          : formatLine(step.seq, step.event),
      );
      if (args.once) process.exit(EXIT.ok);
    }
    if ((step.do === "next-page" || step.do === "live") && step.gap)
      say(
        `events ${step.gap.from}..${step.gap.to} are no longer kept by the hub: they were missed`,
      );
    if (step.do === "next-page") {
      // The replay stopped at a page: read the rest before going live, so a
      // live event can never move the cursor past events still unread.
      nextPage = true;
      ws.close(1000, "next page");
    } else if (step.do === "live") {
      attempt = 0;
      if (step.reset)
        say(`the hub's log was reset (it is at ${step.last}); events since may be missing`);
      say(`live (hub at ${step.last}, from ${st.cursor})`);
      if (!st.newHub && newKinds.length && !warnedOldHub) {
        warnedOldHub = true;
        say(
          `this hub does not send ${newKinds.join(", ")} yet (the 2026-12 hub is not deployed); waiting anyway`,
        );
      }
    }
  };
  ws.onclose = (e) => {
    clearInterval(keepalive);
    if (nextPage) return connect();
    if (e.code === 4001) {
      if (key) {
        say(`the hub refused the stream key (${e.reason || "unauthorized"})`);
        process.exit(EXIT.refused);
      }
      say(
        canonical
          ? "this hub wants a key (its keyless public stream is not on): set WEBHOOKS_STREAM_KEY, or STREAM_KEY in ~/.config/infra/webhooks.env"
          : "this hub wants a key: a custom WEBHOOKS_STREAM_URL takes only WEBHOOKS_CUSTOM_STREAM_KEY (the default key stays with webhooks.snomiao.dev)",
      );
      process.exit(EXIT.notReady);
    }
    if (attempt >= 20) {
      say(`gave up after ${attempt} reconnects`);
      process.exit(EXIT.network);
    }
    const wait = backoffMs(attempt++);
    say(`stream closed (${e.code}); reconnecting in ${wait / 1000}s`);
    setTimeout(connect, wait);
  };
  ws.onerror = () => {
    /* onclose follows and reconnects */
  };
}

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => process.exit(EXIT.ok));
connect();
