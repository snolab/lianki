#!/usr/bin/env bun
/** Real-widget pill drags: instant zones, preview=landing, free move, Escape, tap. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { launchSilent, newSilentContext } from "../qa/silent.mjs";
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
const failures = [];
const check = (ok, label, data) => {
  console.log(`${ok ? "ok" : "FAIL"} ${label} ${JSON.stringify(data ?? {})}`);
  if (!ok) failures.push(label);
};
const ROOT = "[data-debug-widget] section[data-debug-chat]";
let browser;
try {
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error("harness startup timeout")), 60000);
    server.stdout.on("data", (b) => {
      if (String(b).includes("listening")) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on("exit", (code) => {
      clearTimeout(t);
      reject(Error("harness exit " + code));
    });
  });
  browser = await launchSilent(chromium);
  for (const width of [1680, 433])
    for (const action of [
      "fullscreen",
      ...(width > 560 ? ["dock-right"] : []),
      "free",
      "park",
      "cancel",
    ]) {
      const label = `${width}x855/${action}`;
      const context = await newSilentContext(browser, {
        viewport: { width, height: 855 },
        hasTouch: width < 500,
        isMobile: width < 500,
      });
      try {
        await context.addInitScript((src) => {
          localStorage.setItem("lk:debug-widget-src", src);
          localStorage.setItem(
            "lk:pref:chat-view",
            JSON.stringify({
              version: 1,
              state: { full: false, compact: false, etaFolded: false },
            }),
          );
          if (navigator.mediaDevices)
            navigator.mediaDevices.getUserMedia = async () => {
              throw new DOMException("QA", "NotAllowedError");
            };
        }, origin + "/debug-chat.js");
        const page = await context.newPage();
        await page.route("**/*", (r) =>
          new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
        );
        await page.goto(origin + "/harness?min&full&notree&nofrontier");
        const root = page.locator(ROOT),
          grip = root.getByTestId("debug-chat-pill-min");
        await grip.waitFor({ state: "visible" });
        await page.waitForTimeout(350);
        const frames = () =>
          page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
          );
        const before = await root.boundingBox();
        const g = await grip.boundingBox();
        const stored = await page.evaluate(() =>
          ["lk:pref:chat-view", "lk:pref:chat-fold", "lk:debug-chat-pos"].map((k) =>
            localStorage.getItem(k),
          ),
        );
        await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
        await page.mouse.down();
        await page.mouse.move(width / 2, 400, { steps: 10 });
        await frames();
        const zones = await page
          .getByTestId("debug-chat-snap-zone")
          .evaluateAll((xs) => xs.map((x) => x.dataset.zone));
        const expected = width > 560 ? ["fullscreen", "dock-right"] : ["fullscreen"];
        check(
          JSON.stringify(zones) === JSON.stringify(expected),
          `${label} zones visible on drag start`,
          zones,
        );
        if (!zones.length) {
          await page.keyboard.press("Escape");
          await page.mouse.up();
          continue;
        }
        check(
          (await grip.getAttribute("aria-expanded")) === "false",
          `${label} stays minimized while dragging`,
        );
        if (action === "free" || action === "park") {
          if (action === "park") {
            await page.mouse.move(width - 2, 853, { steps: 20 });
            await frames();
            check(
              (await page.getByTestId("debug-chat-snap-preview").count()) === 0,
              `${label} corner stays a free parking spot`,
            );
          }
          await page.mouse.up();
          await frames();
          const after = await root.boundingBox();
          check(
            (await grip.getAttribute("aria-expanded")) === "false",
            `${label} free drop stays minimized`,
          );
          check(
            Math.hypot(after.x - before.x, after.y - before.y) > 20,
            `${label} free drop moves the pill`,
            { before, after },
          );
          await root.getByTestId("debug-chat-restore").click();
          await page.waitForTimeout(320);
          check(
            (await grip.getAttribute("aria-expanded")) === "true",
            `${label} tap still restores`,
          );
          continue;
        }
        const zone = page.locator(
          `[data-testid="debug-chat-snap-zone"][data-zone="${action === "cancel" ? "fullscreen" : action}"]`,
        );
        const z = await zone.boundingBox();
        await page.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 20 });
        await frames();
        const preview = page.getByTestId("debug-chat-snap-preview");
        check((await preview.count()) === 1, `${label} preview appears`);
        if (action === "cancel") {
          await page.keyboard.press("Escape");
          await page.mouse.up();
          await frames();
          const after = await root.boundingBox();
          const afterStored = await page.evaluate(() =>
            ["lk:pref:chat-view", "lk:pref:chat-fold", "lk:debug-chat-pos"].map((k) =>
              localStorage.getItem(k),
            ),
          );
          check(
            (await grip.getAttribute("aria-expanded")) === "false" &&
              ["x", "y", "width", "height"].every((k) => Math.abs(before[k] - after[k]) < 1),
            `${label} Escape restores minimized geometry`,
            { before, after },
          );
          check(
            JSON.stringify(stored) === JSON.stringify(afterStored),
            `${label} Escape keeps preferences`,
            { before: stored, after: afterStored },
          );
          continue;
        }
        await page.waitForTimeout(220);
        const predicted = await preview.boundingBox();
        await page.mouse.up();
        await frames();
        const actual = await root.boundingBox();
        check(
          (await grip.getAttribute("aria-expanded")) === "true" &&
            (await root.getAttribute("data-fullscreen")) !== null,
          `${label} drop restores requested mode`,
        );
        check(
          predicted &&
            ["x", "y", "width", "height"].every((k) => Math.abs(predicted[k] - actual[k]) < 2),
          `${label} preview matches landing`,
          { predicted, actual },
        );
      } catch (error) {
        check(false, label, String(error));
      } finally {
        await context.close();
      }
    }
} catch (error) {
  check(false, "browser regression", String(error));
} finally {
  await browser?.close();
  server.kill();
}
console.log(`${failures.length} failed checks`);
process.exitCode = failures.length ? 1 : 0;
