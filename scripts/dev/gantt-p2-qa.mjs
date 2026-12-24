#!/usr/bin/env bun
/** Synthetic localhost-only Chromium check: 6,000 rows, scroll frame costs,
 * variable-height folded groups, sticky arrows and narrow layout. No user data. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { launchSilent, newSilentContext } from "../qa/silent.mjs";
const MIN = 60_000;
const NOW = Date.now();
const failures = [];
const check = (ok, label, detail) => {
  console.log(`${ok ? "ok" : "FAIL"} ${label} ${JSON.stringify(detail ?? {})}`);
  if (!ok) failures.push(label);
};
const port = await new Promise((resolve, reject) => {
  const s = createServer();
  s.on("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const origin = `http://localhost:${port}`;
const server = spawn(
  "bun",
  ["scripts/dev/debug-widget-server.ts", "--port", String(port), "--no-tunnel"],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let browser;
const timeout = setTimeout(() => {
  console.error("FAIL QA exceeded 120s; closing owned browser");
  void browser?.close();
  server.kill("SIGTERM");
  process.exitCode = 1;
}, 120_000);
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("widget startup timeout")), 60_000);
    server.stdout.on("data", (b) => {
      if (String(b).includes("listening")) {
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
  for (const width of [1440, 390]) {
    const context = await newSilentContext(browser, {
      viewport: { width, height: 844 },
      colorScheme: width < 500 ? "dark" : "light",
    });
    try {
      await context.addInitScript((src) => {
        localStorage.setItem("lk:debug-widget-src", src);
        localStorage.setItem("lk:gantt-hide-done", "false");
        if (navigator.mediaDevices)
          navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException("QA", "NotAllowedError");
          };
      }, `${origin}/debug-chat.js`);
      const page = await context.newPage();
      // Fix Date only: native animation frames/scrolling remain real. This
      // separates scrolling work from unrelated clock-driven chat updates.
      await page.clock.setFixedTime(new Date(NOW));
      await page.route("**/*", (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      await page.goto(`${origin}/harness?open&nofrontier&eta`);
      await page.waitForSelector("[data-debug-widget] [data-debug-chat]");
      const task = (id, i) => ({
        id,
        title: `Fixture ${i}: synthetic timeline`,
        start: NOW - MIN,
        at: NOW + (i + 1) * 1000,
        pct: 25,
      });
      await page.evaluate((t) => globalThis.__etaSet(t), [task("/infra/fixture-0", 0)]);
      await page.getByTestId("debug-chat-eta-bar").click();
      const scroller = page.getByTestId("debug-chat-gantt-scroll");
      const content = page.getByTestId("debug-chat-gantt-content");
      const settle = () =>
        page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      const arch = page.locator('[data-testid="debug-chat-gantt-group"][data-id="arch"]');
      await arch.getByTestId("debug-chat-gantt-toggle").click();
      await settle();
      const tasks = Array.from({ length: 6000 }, (_, i) => task(`/infra/fixture-${i}`, i));
      const mountedAt = performance.now();
      await page.evaluate((t) => globalThis.__etaSet(t), tasks);
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="debug-chat-gantt-group"]')
            ?.getAttribute("data-count") === "6000",
      );
      await settle();
      const mountedMs = performance.now() - mountedAt;
      const rows = page.getByTestId("debug-chat-gantt-row");
      const mounted = await rows.count();
      const bounds = await scroller.evaluate((el) => ({
        h: el.clientHeight,
        top: el.scrollTop,
        max: el.scrollHeight - el.clientHeight,
      }));
      check(mounted <= Math.ceil(bounds.h / 32) + 12, `${width}/6000 DOM bounded to viewport`, {
        mounted,
        mountedMs,
        ...bounds,
      });
      const frames = await scroller.evaluate(async (el) => {
        const times = [];
        const max = el.scrollHeight - el.clientHeight;
        for (let i = 0; i < 12; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const start = performance.now();
          el.scrollTop = (max * i) / 11;
          await new Promise((resolve) => requestAnimationFrame(resolve));
          times.push(performance.now() - start);
        }
        return times;
      });
      await settle();
      const sorted = [...frames].sort((a, b) => a - b);
      check(
        (await rows.count()) <= Math.ceil(bounds.h / 32) + 12,
        `${width}/bottom remains windowed`,
        { mounted: await rows.count() },
      );
      check(
        (await page
          .locator('[data-testid="debug-chat-gantt-row"][data-id="/infra/fixture-5999"]')
          .count()) === 1,
        `${width}/last row reachable`,
      );
      check(sorted[Math.floor(sorted.length * 0.95)] < 100, `${width}/scroll p95 below 100ms`, {
        p50: sorted[Math.floor(sorted.length * 0.5)],
        p95: sorted[Math.floor(sorted.length * 0.95)],
        max: sorted.at(-1),
      });
      // Mid-list row alignment: no blank area after a large programmatic jump.
      await scroller.evaluate((el) => {
        el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
      });
      await settle();
      const cover = await scroller.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const rows = [...el.querySelectorAll('[data-testid="debug-chat-gantt-row"]')].map((x) =>
          x.getBoundingClientRect(),
        );
        return {
          top: Math.min(...rows.map((x) => x.top)),
          bottom: Math.max(...rows.map((x) => x.bottom)),
          viewTop: r.top + 26,
          viewBottom: r.bottom,
        };
      });
      check(
        cover.top <= cover.viewTop && cover.bottom >= cover.viewBottom,
        `${width}/mid-list covers viewport`,
        cover,
      );
      // Horizontal arrows must stick while scrolling, and stay inside the viewport.
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      await settle();
      for (const direction of ["end", "start"]) {
        await scroller.evaluate((el, direction) => {
          el.scrollLeft = direction === "end" ? el.scrollWidth - el.clientWidth : 0;
        }, direction);
        await settle();
        const arrow = page.getByTestId("debug-chat-gantt-off-arrow").first();
        if (await arrow.count()) {
          const g = await arrow.evaluate((el) => {
            const sc = el.closest('[data-testid="debug-chat-gantt-scroll"]');
            const r = el.getBoundingClientRect();
            const v = sc.getBoundingClientRect();
            return {
              left: r.left,
              right: r.right,
              viewLeft: v.left,
              viewRight: v.left + sc.clientWidth,
              position: getComputedStyle(el).position,
              side: el.dataset.side,
            };
          });
          check(
            g.position === "sticky" && g.left >= g.viewLeft - 1 && g.right <= g.viewRight + 1,
            `${width}/${direction} arrow sticky inside view`,
            g,
          );
        } else check(false, `${width}/${direction} fixture has offscreen arrow`);
      }
      const namesFit = await scroller.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll('[data-testid="debug-chat-gantt-name"]')].every((n) => {
          const b = n.getBoundingClientRect();
          return b.left >= r.left - 1 && b.right <= r.left + el.clientWidth + 1;
        });
      });
      check(namesFit, `${width}/rendered sticky names remain inside viewport`);
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      await settle();
      const disclosure = arch.getByTestId("debug-chat-gantt-toggle");
      await disclosure.focus();
      await page.keyboard.press("Enter");
      await settle();
      check(
        (await arch.getAttribute("data-open")) === "false",
        `${width}/large category folds by keyboard`,
      );
      const folded = await scroller.evaluate((el) => ({
        h: el.clientHeight,
        slices: el.querySelectorAll('[data-testid="debug-chat-gantt-slice"]').length,
      }));
      check(
        folded.slices <= Math.ceil(folded.h / 6) + 14,
        `${width}/tall folded category lanes are windowed`,
        folded,
      );
      await scroller.evaluate((el) => {
        el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
      });
      await settle();
      const lanes = await scroller.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const xs = [...el.querySelectorAll('[data-testid="debug-chat-gantt-slice"]')].map((n) =>
          n.getBoundingClientRect(),
        );
        return {
          top: Math.min(...xs.map((x) => x.top)),
          bottom: Math.max(...xs.map((x) => x.bottom)),
          viewTop: r.top + 26,
          viewBottom: r.bottom,
          count: xs.length,
        };
      });
      check(
        lanes.top <= lanes.viewTop && lanes.bottom >= lanes.viewBottom,
        `${width}/middle folded lanes cover viewport`,
        lanes,
      );
      check(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${width}/no outer horizontal overflow`,
      );
      const narrow = await content.evaluate((el) => ({
        width: el.getBoundingClientRect().width,
        scrollWidth: el.closest('[data-testid="debug-chat-gantt-scroll"]').clientWidth,
      }));
      console.log(`metrics ${width} ${JSON.stringify({ mountedMs, frames, narrow })}`);
    } finally {
      await context.close();
    }
  }
} finally {
  clearTimeout(timeout);
  await browser?.close();
  server.kill("SIGTERM");
}
console.log(`Gantt P2: ${failures.length} failure(s)`);
if (failures.length) process.exitCode = 1;
