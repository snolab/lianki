/**
 * /troubleshooting against what a browser actually shows (docs: lib/troubleshooting.ts).
 *
 * - Nothing running: says so.
 * - First-party (lianki.com): the script shows no floating control there, only
 *   the live version attribute on <html>; that alone counts as running.
 * - Any other page mode: the real compiled userscript's floating control, both
 *   unsaved (🔖) and saved (📗), is found by its stable marker.
 *
 * The copied report (#lk-report) must say the same as the rows.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.LIANKI_URL || "https://lianki.com";
const PAGE = `${BASE}/troubleshooting`;
const RUNNING_LABEL = "Userscript running on this page";
const SCRIPT = readFileSync(join(process.cwd(), "public/lianki.user.js"), "utf8");
const WRAPPED = `(function() {\n${SCRIPT}\n})();`;

const runningValue = (page: Page) =>
  page
    .locator("dl > div")
    .filter({ has: page.getByText(RUNNING_LABEL, { exact: true }) })
    .locator("dd");
const report = (page: Page) => page.locator("#lk-report").textContent();
const runAgain = (page: Page) => page.getByRole("button", { name: /run again/i }).click();

test("nothing running: the row and the report say no", async ({ page }) => {
  await page.goto(PAGE);
  await expect(runningValue(page)).toHaveText("no", { timeout: 20_000 });
  await expect(page.getByText(/not running on this page/i)).toBeVisible();
  expect(await report(page)).toContain("seen running: no");
});

test("first-party: the live version attribute counts as running", async ({ page }) => {
  // What publishUserscriptVersion does on lianki.com (lib/userscript-install.ts).
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () =>
      document.documentElement.setAttribute("data-lianki-userscript-version", "2.24.91"),
    );
  });
  await page.goto(PAGE);
  await expect(runningValue(page)).toHaveText("yes (Lianki site mode)", { timeout: 20_000 });
  const text = await report(page);
  expect(text).toContain("seen running: first-party");
  expect(text).not.toContain("checks out"); // signed out here: never healthy
});

test("the real userscript's control, unsaved 🔖 then saved 📗", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__gm = {};
    w.GM_getValue = (k: string, d: unknown = "") => w.__gm[k] ?? d;
    w.GM_setValue = (k: string, v: unknown) => void (w.__gm[k] = v);
    w.GM_deleteValue = (k: string) => void delete w.__gm[k];
    w.GM_info = {
      script: { version: "2.24.91", downloadURL: "https://lianki.com/lianki.user.js" },
    };
    w.GM_xmlhttpRequest = ({ onload }: any) =>
      setTimeout(
        () =>
          onload({
            status: 401,
            ok: false,
            responseText: "Unauthorized",
            responseHeaders: "content-type: text/plain\r\n",
          }),
        20,
      );
  });
  await page.goto(PAGE);
  await expect(runningValue(page)).toHaveText(/^(yes|no)$/, { timeout: 20_000 });
  await page.addScriptTag({ content: WRAPPED });
  const control = page.locator("[data-lianki-control]");
  await expect(control).toHaveText("🔖");

  await runAgain(page);
  await expect(runningValue(page)).toHaveText("yes", { timeout: 20_000 });
  expect(await report(page)).toContain("seen running: control");

  // Save this page as a card: the control turns 📗, and is still found.
  await control.dispatchEvent("click");
  await expect(control).toHaveText("📗", { timeout: 10_000 });
  await control.dispatchEvent("click"); // close the dialog
  await runAgain(page);
  await expect(runningValue(page)).toHaveText("yes", { timeout: 20_000 });
  expect(await report(page)).toContain("seen running: control");
});
