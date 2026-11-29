#!/usr/bin/env bun
/** Actual DebugChat → Gantt → phase-note Escape stack, using only local fixtures.
 * The fixture sets the public UI store before testing. No injected event handlers,
 * React mocks or geometry overrides: every tested action is a mouse/keyboard event.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { launchSilent, newSilentContext } from "../qa/silent.mjs";

const NOW = Date.parse("2026-11-30T00:00:00Z");
const MIN = 60_000;
const SECTION = "[data-debug-widget] section[data-debug-chat]";
const TASKS = [
  {
    id: "/chat/escape-fixture",
    title: "Escape fixture",
    start: NOW - 60 * MIN,
    at: NOW + 30 * MIN,
    pct: 40,
    ticks: [
      { at: NOW - 60 * MIN, kind: "status", status: "doing", by: "fixture", changeId: "start" },
      { at: NOW - 15 * MIN, kind: "status", status: "review", by: "fixture", changeId: "review" },
    ],
  },
];
const failures = [];
const check = (ok, label, detail) => {
  console.log(`${ok ? "ok" : "FAIL"} ${label} ${JSON.stringify(detail ?? {})}`);
  if (!ok) failures.push(label);
};
const port = await new Promise((resolve, reject) => {
  const socket = createServer();
  socket.on("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const p = socket.address().port;
    socket.close(() => resolve(p));
  });
});
const origin = `http://localhost:${port}`;
const server = spawn(
  "bun",
  ["scripts/dev/debug-widget-server.ts", "--port", String(port), "--no-tunnel"],
  {
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let browser;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("widget startup timeout")), 60_000);
    server.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on("exit", (code) => {
      clearTimeout(timer);
      reject(Error(`widget exit ${code}`));
    });
  });
  browser = await launchSilent(chromium);
  for (const width of [1440, 390])
    for (const mode of width > 560 ? ["screen", "side"] : ["screen"]) {
      const label = `${width}x844/${mode}`;
      const context = await newSilentContext(browser, {
        viewport: { width, height: 844 },
        hasTouch: width < 500,
        isMobile: width < 500,
      });
      try {
        await context.addInitScript(
          ({ src, mode }) => {
            localStorage.setItem("lk:debug-widget-src", src);
            localStorage.setItem(
              "lk:pref:chat-view",
              JSON.stringify({
                version: 1,
                state: { full: true, fullMode: mode, compact: false, etaFolded: false },
              }),
            );
            if (navigator.mediaDevices)
              navigator.mediaDevices.getUserMedia = async () => {
                throw new DOMException("QA", "NotAllowedError");
              };
            const original = Storage.prototype.setItem;
            globalThis.__escapeWrites = [];
            globalThis.__escapeRecording = false;
            Storage.prototype.setItem = function (key, value) {
              if (
                globalThis.__escapeRecording &&
                [
                  "lk:pref:chat-view",
                  "lk:pref:chat-dock",
                  "lk:debug-chat-pos",
                  "lk:agent-pos",
                ].includes(key)
              )
                globalThis.__escapeWrites.push({ key, value });
              return original.call(this, key, value);
            };
          },
          { src: `${origin}/debug-chat.js`, mode },
        );
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        await page.clock.install({ time: NOW });
        await page.goto(`${origin}/harness?open&nofrontier&eta&full`);
        await page.locator(`${SECTION}[data-fullscreen]`).waitFor();
        await page.evaluate(
          ({ mode, tasks }) => {
            // Same public store action used by real snap-mode selection; setup only.
            globalThis.__lkUiStores
              .get("lk:pref:chat-view")
              .setState({ full: true, fullMode: mode });
            globalThis.__etaSet(tasks);
          },
          { mode, tasks: TASKS },
        );
        const settle = () => page.clock.runFor(150);
        await settle();
        const state = () =>
          page.evaluate((section) => {
            const el = document.querySelector(section);
            const r = el.getBoundingClientRect();
            const store = globalThis.__lkUiStores.get("lk:pref:chat-view").getState();
            return {
              full: el.hasAttribute("data-fullscreen"),
              mode: store.fullMode,
              keptFull: store.full,
              box: { x: r.x, y: r.y, width: r.width, height: r.height },
              pref: localStorage.getItem("lk:pref:chat-view"),
              writes: globalThis.__escapeWrites,
            };
          }, SECTION);
        const initial = await state();
        check(
          initial.full && initial.keptFull && initial.mode === mode,
          `${label}: fixture starts in requested outer chat mode`,
          initial,
        );
        check(
          mode === "screen"
            ? Math.abs(initial.box.width - width) < 1
            : initial.box.width < width && initial.box.x > 0,
          `${label}: real outer geometry matches mode`,
          initial.box,
        );
        await page.getByTestId("debug-chat-eta-bar").click();
        await settle();
        const chart = page.getByTestId("debug-chat-gantt");
        check((await chart.count()) === 1, `${label}: actual chat opens Gantt`);
        const point = await chart.evaluate((el) => {
          const sc = el.querySelector('[data-testid="debug-chat-gantt-scroll"]');
          const clip = sc.getBoundingClientRect();
          const segs = Array.from(
            el.querySelectorAll(
              '[data-testid="debug-chat-gantt-state-segment"][data-status="review"]',
            ),
          );
          for (const seg of segs) {
            const r = seg.getBoundingClientRect();
            const y = r.top + Math.min(4, r.height / 2);
            for (
              let x = Math.min(r.right - 2, clip.right - 2);
              x >= Math.max(r.left + 2, clip.left + 2);
              x -= 4
            ) {
              const hit = document.elementFromPoint(x, y);
              if (
                y > clip.top + 30 &&
                y < clip.bottom &&
                (hit === seg || hit?.closest('[data-testid="debug-chat-gantt-slice"]'))
              )
                return { x, y };
            }
          }
          return null;
        });
        check(!!point, `${label}: phase has a real visible mouse hit`, point);
        if (!point) continue;
        await page.mouse.click(point.x, point.y);
        await settle();
        const note = page.getByTestId("debug-chat-gantt-tick-note");
        check((await note.count()) === 1, `${label}: actual phase click opens note`);
        if (!(await note.count())) continue;
        const before = await state();
        await page.evaluate(() => {
          globalThis.__escapeWrites = [];
          globalThis.__escapeRecording = true;
        });
        const sameOuter = (after) =>
          after.full &&
          after.keptFull &&
          after.mode === before.mode &&
          after.pref === before.pref &&
          Object.keys(before.box).every((k) => Math.abs(after.box[k] - before.box[k]) < 1);
        await page.keyboard.press("Escape");
        await settle();
        let after = await state();
        check(
          (await note.count()) === 0 && (await chart.count()) === 1,
          `${label}: first Escape closes only phase note`,
        );
        check(sameOuter(after), `${label}: first Escape preserves outer full/mode/rectangle/pref`, {
          before,
          after,
        });
        check(
          after.writes.length === 0,
          `${label}: first Escape produces zero outer view writes`,
          after.writes,
        );
        await page.keyboard.press("Escape");
        await settle();
        after = await state();
        check((await chart.count()) === 0, `${label}: second Escape closes Gantt`);
        check(
          sameOuter(after),
          `${label}: second Escape preserves outer full/mode/rectangle/pref`,
          { before, after },
        );
        check(
          after.writes.length === 0,
          `${label}: first two Escapes produce zero outer view writes`,
          after.writes,
        );
        await page.evaluate(() => {
          globalThis.__escapeWrites = [];
        });
        await page.keyboard.press("Escape");
        await settle();
        after = await state();
        const saved = JSON.parse(after.pref);
        check(
          !after.full && !after.keptFull && saved.state.full === false,
          `${label}: third Escape normally leaves outer fullscreen`,
          after,
        );
        check(
          after.writes.some(
            (w) => w.key === "lk:pref:chat-view" && JSON.parse(w.value).state.full === false,
          ),
          `${label}: third Escape persists full:false`,
          after.writes,
        );
      } finally {
        await context.close();
      }
    }
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
console.log(`${failures.length} failed checks`);
if (failures.length) process.exitCode = 1;
