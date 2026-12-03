#!/usr/bin/env bun
/** Real Chromium regressions for state notes and gesture-local pinch locks/anchors.
 * Uses only synthetic tasks on the localhost widget harness. No layout mocks.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { launchSilent, newSilentContext } from "../qa/silent.mjs";

const MIN = 60_000;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const TASKS = [
  {
    id: "/chat/alpha",
    title: "Alpha",
    start: NOW - 60 * MIN,
    at: NOW + 30 * MIN,
    pct: 40,
    ticks: [
      { at: NOW - 60 * MIN, kind: "status", status: "doing", by: "fixture", changeId: "a-start" },
      { at: NOW - 15 * MIN, kind: "status", status: "review", by: "fixture", changeId: "a-review" },
    ],
  },
  ...["chat", "words", "import", "ui", "arch"].flatMap((group, g) =>
    Array.from({ length: 4 }, (_, i) => ({
      id: `/${{ chat: "chat", words: "words", import: "import", ui: "web", arch: "infra" }[group]}/fixture-${i}`,
      title: `${group} ${i}`,
      start: NOW - (45 + i * 4) * MIN,
      at: NOW + (20 + g * 2 + i) * MIN,
      pct: 20,
    })),
  ),
];
const failures = [];
const check = (ok, what, details) => {
  console.log(`${ok ? "ok" : "FAIL"} ${what} ${JSON.stringify(details ?? {})}`);
  if (!ok) failures.push(what);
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
      reject(Error(`widget server exit ${code}`));
    });
  });
  browser = await launchSilent(chromium);
  for (const width of [1440, 390]) {
    const context = await newSilentContext(browser, {
      viewport: { width, height: 844 },
      hasTouch: true,
      isMobile: width < 500,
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
      await page.route("**/*", (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      await page.clock.install({ time: NOW });
      await page.goto(`${origin}/harness?open&nofrontier&eta`);
      await page.waitForSelector("[data-debug-widget] [data-debug-chat]");
      await page.evaluate((tasks) => globalThis.__etaSet(tasks), TASKS);
      await page.clock.runFor(400);
      await page.getByTestId("debug-chat-eta-bar").click();
      await page.clock.runFor(400);
      const scroller = page.getByTestId("debug-chat-gantt-scroll");
      const content = page.getByTestId("debug-chat-gantt-content");
      const settle = () => page.clock.runFor(100);
      const group = (id) => page.locator(`[data-testid="debug-chat-gantt-group"][data-id="${id}"]`);
      const toggle = async (id, open) => {
        const row = group(id);
        if (!(await row.count())) {
          await scroller.evaluate((el) => {
            el.scrollTop = 0;
          });
          await settle();
          for (let i = 0; !(await row.count()) && i < 20; i++) {
            await scroller.evaluate((el) => {
              el.scrollTop += el.clientHeight / 2;
            });
            await settle();
          }
        }
        if ((await row.getAttribute("data-open")) === String(open)) return;
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle();
        const button = row.getByTestId("debug-chat-gantt-toggle");
        // At the 18px row floor the existing 40px pointer targets overlap.
        // Keyboard disclosure sets up the pinch case through the real UI without
        // confusing that separate hit-target issue with the scroll anchor invariant.
        await button.focus();
        await page.keyboard.press("Enter");
        await settle();
        check(
          (await row.getAttribute("data-open")) === String(open),
          `${width}/toggle: ${id} ${open ? "opens" : "closes"} by keyboard`,
        );
      };
      const setAll = async (open) => {
        for (const id of ["chat", "words", "import", "ui", "arch"]) await toggle(id, open);
      };
      const geometry = () =>
        scroller.evaluate((el) => {
          const r = el.getBoundingClientRect();
          // Virtual rows no longer carry flow margins and may not start at
          // index zero. Measure the full list's actual space, not its DOM slice.
          const list = el.querySelector('[data-testid="debug-chat-gantt-rows"]');
          const head = Math.round(0.5 * el.clientHeight);
          const total = list.getBoundingClientRect().height - 2 * head - 2;
          const originY = list.getBoundingClientRect().top + el.scrollTop - r.top + head + 2;
          return {
            top: r.top,
            width: el.clientWidth,
            height: el.clientHeight,
            scrollTop: el.scrollTop,
            total,
            originY,
            rowH: Number(el.querySelector('[data-testid="debug-chat-gantt-content"]').dataset.rowH),
            open: Array.from(
              el.querySelectorAll('[data-testid="debug-chat-gantt-group"][data-open="true"]'),
            ).map((x) => x.dataset.id),
          };
        });
      const clickSegment = async (container, label, expectedRange, allowSlice = false) => {
        await container.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle();
        // Pick an actually visible point, excluding labels/ticks which intentionally own their hit areas.
        const point = await container.evaluate((el, slice) => {
          const sc = el.closest('[data-testid="debug-chat-gantt-scroll"]');
          const clip = sc.getBoundingClientRect();
          const candidates = Array.from(
            el.querySelectorAll('[data-testid="debug-chat-gantt-state-segment"]'),
          );
          candidates.sort(
            (a, b) => (b.dataset.status === "review") - (a.dataset.status === "review"),
          );
          for (const seg of candidates) {
            const r = seg.getBoundingClientRect();
            const left = Math.max(r.left + 2, clip.left + 2);
            const right = Math.min(r.right - 2, clip.right - 2);
            const y = Math.max(clip.top + 30, r.top + Math.min(4, r.height / 2));
            if (y >= r.bottom || y >= clip.bottom) continue;
            for (let x = right; x >= left; x -= 5) {
              const hit = document.elementFromPoint(x, y);
              if (
                hit === seg ||
                (slice && hit?.closest('[data-testid="debug-chat-gantt-slice"]'))
              ) {
                return { x, y, status: seg.dataset.status, title: seg.getAttribute("aria-label") };
              }
            }
          }
          return null;
        }, allowSlice);
        check(!!point, `${width}/${label}: a visible state segment owns a pointer hit`, point);
        if (!point) return;
        await page.mouse.click(point.x, point.y);
        await settle();
        const note = page.getByTestId("debug-chat-gantt-tick-note");
        const visible = (await note.count()) === 1;
        check(visible, `${width}/${label}: clicking a segment opens the note`);
        if (!visible) return;
        const text = await note.innerText();
        const [stateLabel, duration] = point.title.split(" · ");
        check(
          text.includes(stateLabel) && text.includes(duration),
          `${width}/${label}: note includes status and duration`,
          { text, stateLabel, duration },
        );
        const range = await note.locator("time").evaluateAll((xs) => xs.map((x) => x.dateTime));
        check(
          JSON.stringify(range) ===
            JSON.stringify(expectedRange.map((t) => new Date(t).toISOString())),
          `${width}/${label}: note includes both exact endpoints`,
          range,
        );
        await page.getByTestId("debug-chat-gantt-tick-close").click();
        await settle();
        check((await note.count()) === 0, `${width}/${label}: close dismisses the note`);
        await page.mouse.click(point.x, point.y);
        await settle();
        if (await note.count()) {
          await page.keyboard.press("Escape");
          await settle();
          check(
            (await note.count()) === 0 &&
              (await page.getByTestId("debug-chat-gantt").count()) === 1,
            `${width}/${label}: Escape dismisses the note before the chart`,
          );
        }
      };
      // A folded slice preserves its normal category-opening action as well as the note.
      await clickSegment(group("chat"), "folded slice", [NOW - 15 * MIN, NOW + 30 * MIN], true);
      await toggle("chat", true);
      await clickSegment(
        page.locator('[data-testid="debug-chat-gantt-row"][data-id="/chat/alpha"]'),
        "task row",
        [NOW - 15 * MIN, NOW + 30 * MIN],
      );
      await clickSegment(group("chat"), "expanded rollup", [NOW - 60 * MIN, NOW + 30 * MIN]);

      const cdp = await context.newCDPSession(page);
      const touch = async (type, points) => {
        await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
        await settle();
      };
      const points = (cx, cy, dx, dy) => [
        { x: cx - dx / 2, y: cy - dy / 2 },
        { x: cx + dx / 2, y: cy + dy / 2 },
      ];
      const centreChat = async () => {
        await group("chat").evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle();
        const b = await group("chat").boundingBox();
        return { cx: width / 2, cy: b.y + b.height / 2 };
      };
      const anchorCheck = async (before, cy, label) => {
        const after = await geometry();
        const fraction = (before.scrollTop + cy - before.top - before.originY) / before.total;
        const actualY = after.top + after.originY + fraction * after.total - after.scrollTop;
        check(
          Math.abs(actualY - cy) <= 2,
          `${width}/${label}: post-render row position stays under centroid`,
          { errorPx: actualY - cy, before, after },
        );
        return after;
      };
      await setAll(false);
      let { cx, cy } = await centreChat();
      let before = await geometry();
      await touch("touchStart", points(cx, cy, 60, 60));
      await touch("touchMove", points(cx, cy, 100, 62));
      await touch("touchMove", points(cx, cy, 120, 200));
      let after = await geometry();
      check(
        after.rowH === before.rowH && JSON.stringify(after.open) === JSON.stringify(before.open),
        `${width}/axis lock: a horizontal pinch stays horizontal after a diagonal move`,
        { before, after },
      );
      await touch("touchEnd", []);

      ({ cx, cy } = await centreChat());
      before = await geometry();
      await touch("touchStart", points(cx, cy, 60, 100));
      await touch("touchMove", points(cx, cy, 60, 135));
      after = await anchorCheck(before, cy, "semantic expand");
      check(after.open.includes("chat"), `${width}/semantic expand: category opens`);
      await touch("touchEnd", []);
      // Reach the height ceiling, then fold via real UI without resetting the height.
      ({ cx, cy } = await centreChat());
      await touch("touchStart", points(cx, cy, 60, 60));
      await touch("touchMove", points(cx, cy, 60, 240));
      await touch("touchEnd", []);
      check(
        Number(await content.getAttribute("data-row-h")) === 72,
        `${width}/ceiling setup: rows reach 72px`,
      );
      await setAll(false);
      ({ cx, cy } = await centreChat());
      before = await geometry();
      await touch("touchStart", points(cx, cy, 60, 100));
      await touch("touchMove", points(cx, cy, 60, 135));
      after = await anchorCheck(before, cy, "ceiling disclosure");
      check(
        after.rowH === 72 && after.open.includes("chat"),
        `${width}/ceiling disclosure: unchanged 72px height still applies new category geometry`,
      );
      await touch("touchEnd", []);
      // Reach the floor, reopen via real UI, then collapse while height stays clamped.
      ({ cx, cy } = await centreChat());
      await touch("touchStart", points(cx, cy, 60, 240));
      await touch("touchMove", points(cx, cy, 60, 24));
      await touch("touchEnd", []);
      check(
        Number(await content.getAttribute("data-row-h")) === 18,
        `${width}/floor setup: rows reach 18px`,
      );
      await setAll(true);
      ({ cx, cy } = await centreChat());
      before = await geometry();
      await touch("touchStart", points(cx, cy, 60, 100));
      await touch("touchMove", points(cx, cy, 60, 75));
      after = await anchorCheck(before, cy, "floor disclosure");
      check(
        after.rowH === 18 && !after.open.includes("chat"),
        `${width}/floor disclosure: unchanged 18px height still applies new category geometry`,
      );
      await touch("touchEnd", []);
      // At the 18px task-row floor, disclosure hit targets must fit wholly
      // inside their category rows rather than steal adjacent categories' taps.
      await setAll(false);
      for (const id of ["chat", "words", "import", "ui", "arch"]) {
        await setAll(false);
        const row = group(id);
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle();
        const button = row.getByTestId("debug-chat-gantt-toggle");
        const hit = await button.evaluate((el) => {
          const b = el.getBoundingClientRect();
          const row = el.closest('[data-testid="debug-chat-gantt-group"]');
          const r = row.getBoundingClientRect();
          const pseudoH = parseFloat(getComputedStyle(el, "::before").height);
          const h = Math.max(b.height, Number.isFinite(pseudoH) ? pseudoH : b.height);
          const x = b.left + b.width / 2,
            y = b.top + b.height / 2;
          return {
            x,
            y,
            rowTop: r.top,
            rowBottom: r.bottom,
            hitTop: y - h / 2,
            hitBottom: y + h / 2,
            hitId: document
              .elementFromPoint(x, y)
              ?.closest('[data-testid="debug-chat-gantt-group"]')
              ?.getAttribute("data-id"),
          };
        });
        check(
          hit.hitTop >= hit.rowTop - 0.5 && hit.hitBottom <= hit.rowBottom + 0.5,
          `${width}/18px ${id}: 40px touch target fits category row`,
          hit,
        );
        check(
          hit.hitId === id,
          `${width}/18px ${id}: pointer center belongs to intended category`,
          hit,
        );
        await page.mouse.click(hit.x, hit.y);
        await settle();
        const opened = await page
          .locator('[data-testid="debug-chat-gantt-group"][data-open="true"]')
          .evaluateAll((els) => els.map((el) => el.dataset.id));
        check(
          JSON.stringify(opened) === JSON.stringify([id]),
          `${width}/18px ${id}: pointer opens only intended category`,
          opened,
        );
      }
      check(
        (await page.evaluate(() => visualViewport?.scale ?? 1)) === 1,
        `${width}: the page itself never zooms`,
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
