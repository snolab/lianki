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
/** The release's current version, from the metadata userscript managers read. */
const META = readFileSync(join(process.cwd(), "public/lianki.meta.js"), "utf8");
const VERSION = /\/\/ @version\s+(\S+)/.exec(META)?.[1];
if (!VERSION) throw new Error("no @version in public/lianki.meta.js");

const runningValue = (page: Page) =>
  page
    .locator("dl > div")
    .filter({ has: page.getByText(RUNNING_LABEL, { exact: true }) })
    .locator("dd");
const report = (page: Page) => page.locator("#lk-report").textContent();
const runAgain = (page: Page) =>
  page.getByRole("button", { name: "Run checks again", exact: true }).click();
/** The on-screen headline only: never the collapsed report below it. */
const headline = (page: Page) => page.locator("[data-lk-verdict]");
const versionValue = (page: Page) =>
  page
    .locator("dl > div")
    .filter({ has: page.getByText("Version", { exact: true }) })
    .locator("dd");

test("nothing running: the row and the report say no", async ({ page }) => {
  await page.goto(PAGE);
  await expect(runningValue(page)).toHaveText("no", { timeout: 20_000 });
  await expect(headline(page)).toContainText(/not running on this page/i);
  await expect(headline(page)).toHaveAttribute("data-lk-verdict", "bad");
  expect(await report(page)).toContain("seen running: no");
});

test("first-party: the live version attribute counts as running", async ({ page }) => {
  // What publishUserscriptVersion does on lianki.com (lib/userscript-install.ts).
  await page.addInitScript((version) => {
    document.addEventListener("DOMContentLoaded", () =>
      document.documentElement.setAttribute("data-lianki-userscript-version", version),
    );
  }, VERSION);
  await page.goto(PAGE);
  await expect(runningValue(page)).toHaveText("yes (Lianki site mode)", { timeout: 20_000 });
  const text = await report(page);
  expect(text).toContain("seen running: first-party");
  expect(text).not.toContain("checks out"); // signed out here: never healthy
  await expect(headline(page)).toContainText(/signed out/i);
  await expect(headline(page)).not.toContainText(/checks out/i);
  await expect(versionValue(page)).toHaveText(VERSION);
});

test("the real userscript's control, unsaved 🔖 then saved 📗", async ({ page }) => {
  await page.addInitScript((version) => {
    const w = window as any;
    w.__gm = {};
    w.GM_getValue = (k: string, d: unknown = "") => w.__gm[k] ?? d;
    w.GM_setValue = (k: string, v: unknown) => void (w.__gm[k] = v);
    w.GM_deleteValue = (k: string) => void delete w.__gm[k];
    w.GM_info = {
      script: { version, downloadURL: "https://lianki.com/lianki.user.js" },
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
  }, VERSION);
  await page.goto(PAGE);
  // A fresh guest gets the first-run "How do you want to start?" dialog, which
  // sits over the page and takes the clicks below: answer it as a person would.
  await page.getByRole("button", { name: "Use it on this device", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "How do you want to start?" })).toBeHidden();
  await expect(runningValue(page)).toHaveText(/^(yes|no)$/, { timeout: 20_000 });
  await page.addScriptTag({ content: WRAPPED });
  const control = page.locator("[data-lianki-control]");
  await expect(control).toHaveText("🔖");

  await runAgain(page);
  await expect(runningValue(page)).toHaveText("yes", { timeout: 20_000 });
  expect(await report(page)).toContain("seen running: control");
  // A control alone reports no version: running, version unknown, never "up to date".
  await expect(versionValue(page)).toHaveText("unknown");
  await expect(headline(page)).toContainText(/version could not be read/i);
  await expect(headline(page)).not.toContainText(/up to date|checks out/i);
  expect(await report(page)).toMatch(/verdict \(warn\): .*version could not be read/);

  // Save this page as a card: the control turns 📗, and is still found.
  await control.dispatchEvent("click");
  await expect(control).toHaveText("📗", { timeout: 10_000 });
  await control.dispatchEvent("click"); // close the dialog
  await runAgain(page);
  await expect(runningValue(page)).toHaveText("yes", { timeout: 20_000 });
  expect(await report(page)).toContain("seen running: control");
});
