/**
 * /troubleshooting against what a browser actually shows (docs: lib/troubleshooting.ts).
 *
 * - Nothing running: says so.
 * - First-party (lianki.com): the real compiled userscript shows no floating
 *   control there; it publishes its version on <html>, which alone counts as
 *   running, and removes it on unload. lianki.com is served from LIANKI_URL by
 *   routing, so this runs against any build.
 * - Site mode on an origin outside the allowlist: the script runs, no marker.
 * - Any other page mode: the real compiled userscript's floating control, both
 *   unsaved (🔖) and saved (📗), is found by its stable marker, and <html>
 *   carries no version.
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

/** GM_* stubs a userscript manager would provide; signed out (every request 401). */
const gmStubs = (version: string, downloadURL: string) => `
  window.__gm = {};
  window.GM_getValue = (k, d = "") => window.__gm[k] ?? d;
  window.GM_setValue = (k, v) => void (window.__gm[k] = v);
  window.GM_deleteValue = (k) => void delete window.__gm[k];
  window.GM_info = { script: { version: ${JSON.stringify(version)}, downloadURL: ${JSON.stringify(downloadURL)} } };
  window.GM_xmlhttpRequest = ({ onload }) =>
    setTimeout(() => onload({ status: 401, ok: false, responseText: "Unauthorized",
      responseHeaders: "content-type: text/plain\\r\\n" }), 20);
`;
/** Run the real bundle as a manager would: after the DOM is parsed. */
const runAtDocumentEnd = (page: Page, version: string, downloadURL: string) =>
  page.addInitScript({
    content: `${gmStubs(version, downloadURL)}
document.addEventListener("DOMContentLoaded", () => { ${WRAPPED} });`,
  });
/** Serve LIANKI_URL's pages under `origin`, so the page's own origin is the one tested. */
async function serveAs(page: Page, origin: string) {
  const base = new URL(BASE).origin;
  if (origin === base) return;
  await page.route(`${origin}/**`, async (route) => {
    const url = base + route.request().url().slice(origin.length);
    await route.fulfill({ response: await route.fetch({ url }) });
  });
}
// Requests still in flight when a test ends must not fail it from a dead route.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const answerFirstRun = async (page: Page) => {
  await page.getByRole("button", { name: "Use it on this device", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "How do you want to start?" })).toBeHidden();
};

test("first-party: the real userscript publishes its version on lianki.com and removes it on unload", async ({
  page,
}) => {
  const site = "https://lianki.com";
  await serveAs(page, site);
  await runAtDocumentEnd(page, VERSION, `${site}/lianki.user.js`);
  await page.goto(`${site}/troubleshooting`);
  await expect(page.locator("html")).toHaveAttribute("data-lianki-userscript-version", VERSION);
  await expect(runningValue(page)).toHaveText("yes (Lianki site mode)", { timeout: 20_000 });
  await expect(page.locator("[data-lianki-control]")).toHaveCount(0);
  const text = await report(page);
  expect(text).toContain("seen running: first-party");
  expect(text).not.toContain("checks out"); // signed out here: never healthy
  // A confirmed version, signed out: warn, never healthy. Which warn depends on
  // what the server releases: this build's own Worker expects VERSION ("up to
  // date. You are signed out"); a server already on a newer script says older.
  const meta = await (await page.request.get(`${BASE}/lianki.meta.js`)).text();
  const served = /\/\/ @version\s+(\S+)/.exec(meta)?.[1];
  await expect(headline(page)).toHaveAttribute("data-lk-verdict", "warn");
  if (served === VERSION) {
    await expect(headline(page)).toContainText(/up to date/i);
    await expect(headline(page)).toContainText(/signed out/i);
  } else {
    await expect(headline(page)).toContainText(`version ${VERSION} is older than ${served}`);
  }
  await expect(headline(page)).not.toContainText(/checks out|could not be read/i);
  await expect(versionValue(page)).toHaveText(VERSION);

  // Unloading the script takes its marker with it.
  await answerFirstRun(page);
  await page.evaluate(() => (globalThis as any).unload_Lianki());
  await expect(page.locator("html")).not.toHaveAttribute("data-lianki-userscript-version", /.*/);
  await runAgain(page);
  await expect(runningValue(page)).toHaveText("no", { timeout: 20_000 });
});

test("site mode outside the allowlist publishes no version", async ({ page }) => {
  const site = "https://lianki-mirror.test";
  await serveAs(page, site);
  await runAtDocumentEnd(page, VERSION, `${site}/lianki.user.js`);
  await page.goto(`${site}/troubleshooting`);
  await expect
    .poll(() => page.evaluate(() => (window as any).LIANKI_USERSCRIPT_INSTALLED === true))
    .toBe(true);
  await expect(runningValue(page)).toHaveText(/^(yes|no)$/, { timeout: 20_000 });
  await expect(page.locator("html")).not.toHaveAttribute("data-lianki-userscript-version", /.*/);
  await expect(page.locator("[data-lianki-control]")).toHaveCount(0);
  expect(await report(page)).toContain("seen running: no");
});

test("the real userscript's control, unsaved 🔖 then saved 📗", async ({ page }) => {
  // Installed from another origin: this page is then an ordinary page for it
  // (page mode, floating control), whichever LIANKI_URL serves it.
  await page.addInitScript({
    content: gmStubs(VERSION, "https://lianki-mirror.test/lianki.user.js"),
  });
  await page.goto(PAGE);
  // A fresh guest gets the first-run "How do you want to start?" dialog, which
  // sits over the page and takes the clicks below: answer it as a person would.
  await answerFirstRun(page);
  await expect(runningValue(page)).toHaveText(/^(yes|no)$/, { timeout: 20_000 });
  await page.addScriptTag({ content: WRAPPED });
  const control = page.locator("[data-lianki-control]");
  await expect(control).toHaveText("🔖");
  await expect(page.locator("html")).not.toHaveAttribute("data-lianki-userscript-version", /.*/);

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
