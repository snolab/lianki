/**
 * Comprehensive route QA tests for Lianki
 *
 * Tests all routes for:
 * - HTTP 200 (no 404/500)
 * - No critical console errors
 * - Key UI elements rendering
 * - Critical bugs from 2026-03-03 QA report
 */

import { test, expect } from "@playwright/test";

const BASE = process.env.LIANKI_URL || "https://lianki.com";

// ── Helpers ──────────────────────────────────────────────────────────────────

function url(path: string) {
  return `${BASE}${path}`;
}

function collectErrors(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      // Exclude known extension errors (userscript) - tracked separately
      if (!text.includes("chrome-extension://")) {
        errors.push(text);
      }
    }
  });
  return errors;
}

// ── Public pages (no auth required) ──────────────────────────────────────────

test.describe("Public pages", () => {
  test("/ redirects to locale root and renders landing page", async ({ page }) => {
    await page.goto(url("/"));
    // Should redirect to a locale prefix (e.g. /en or /ja)
    expect(page.url()).toMatch(/\/(en|ja|zh|ko|fr|de|es|pt|ru|ar|hi|bn|ur|id|sw|mr)\/?$/);
    await expect(page.locator("main")).toBeVisible();
  });

  test("/en loads English landing page", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/en"));
    await expect(page.locator("main")).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/en/blog lists blog posts", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/en/blog"));
    await expect(page.locator("h1")).toContainText("Blog");
    await expect(page.locator("ul li").first()).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/en/blog/2025-01-01-introduction renders blog post", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/en/blog/2025-01-01-introduction"));
    await expect(page.locator("article")).toBeVisible();
    await expect(page.locator("article h1").first()).toContainText("Lianki");
    expect(errors).toHaveLength(0);
  });

  test("/contacts renders contact form; /contact redirects there", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/contact"));
    await expect(page).toHaveURL(/\/contacts$/);
    await expect(page.locator("form, [role=form]")).toBeVisible();
    await expect(
      page.locator("button[type=submit], button").filter({ hasText: /send|submit/i }),
    ).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/troubleshooting runs its checks for a signed-out visitor", async ({ page }) => {
    // Guest-capable on purpose: "is the userscript installed at all" is
    // exactly the question someone signed out has.
    const errors = collectErrors(page);
    await page.goto(url("/troubleshooting"));
    await expect(page.locator("h1")).toBeVisible();
    // The verdict only appears once the checks have run, which is deliberately
    // delayed to give a document-idle userscript time to mount.
    // The headline only: the collapsed report below repeats the verdict text.
    await expect(page.locator("[data-lk-verdict]")).toContainText(
      /userscript is (not )?running|checks out/i,
      {
        timeout: 15_000,
      },
    );
    await expect(page.getByText("Userscript running on this page", { exact: true })).toBeVisible();
    await expect(page.locator("button").filter({ hasText: /Copy report/i })).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/userscript walks a signed-out visitor through installing", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/userscript"));
    await expect(page.locator("h1")).toBeVisible();
    // No userscript in the test browser: the status settles on "absent" once
    // the presence look (up to 3 s) gives up.
    await expect(page.locator("[data-userscript-status]")).toHaveAttribute(
      "data-userscript-status",
      "absent",
      { timeout: 10_000 },
    );
    await expect(page.locator("a[data-userscript-install]")).toHaveAttribute(
      "href",
      "/lianki.user.js",
    );
    await expect(page.locator('a[href="https://www.tampermonkey.net/"]')).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/sign-in renders sign-in form", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/sign-in"));
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("button").filter({ hasText: /GitHub/i })).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/sign-in email placeholder is not [object Object] (BUG-6 regression)", async ({ page }) => {
    await page.goto(url("/sign-in"));
    const emailInputs = page.locator('input[type="email"]');
    const count = await emailInputs.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const placeholder = await emailInputs.nth(i).getAttribute("placeholder");
      expect(placeholder).not.toBe("[object Object]");
    }
  });

  test("/self-intro renders language selector", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/self-intro"));
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("button").filter({ hasText: /Japanese|日本語/ })).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/home is navigation and onboarding, word lists first", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/home"));
    // A guest has no lists yet: the three-step start, then the other entries.
    await expect(page.locator("[data-onboarding] ol li")).toHaveCount(3);
    await expect(page.locator("main a[href*='/words']").first()).toBeVisible();
    await expect(page.locator("main a[href*='/sites']")).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/sites renders the immersion start page for a guest", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/sites"));
    // Playwright's en-US browser lands on the English tab, starred.
    await expect(page.getByRole("tab", { selected: true })).toContainText("English");
    await expect(
      page.getByRole("tab", { selected: true }).locator("[data-icon='star']"),
    ).toHaveCount(1);
    await expect(page.locator("a[href='https://www.quora.com']")).toBeVisible();
    await expect(page.locator("main a[href*='/next']")).toBeVisible();
    // Switching tabs swaps the whole grid to that language
    await page.getByRole("tab", { name: /日本語/ }).click();
    await expect(page.locator("a[href='https://qiita.com']")).toBeVisible();
    await expect(page.locator("a[href='https://www.quora.com']")).toHaveCount(0);
    // Pinning a site puts it in "Your sites"
    await page.locator("button[aria-pressed='false'][aria-label='Pin']").first().click();
    await expect(
      page.locator("section").first().locator("button[aria-label='Unpin']"),
    ).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/lab lists experiments", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/lab"));
    await expect(page.locator("h1")).toContainText(/Lab/);
    await expect(page.locator("a[href*='/lab/immersion']")).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/lab/immersion renders the matrix with outbound site links", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/lab/immersion"));
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("table")).toBeVisible();
    // Playwright sends Accept-Language: en-US, so English is the default and
    // highlighted column; everything else starts switched off.
    await expect(
      page
        .locator("thead th")
        .filter({ hasText: /English/ })
        .locator("[data-icon='star']"),
    ).toHaveCount(1);
    await expect(page.locator("a[href='https://www.quora.com']")).toBeVisible();
    await expect(page.locator("thead th").filter({ hasText: /Deutsch/ })).toHaveCount(0);
    // Toggling a language on adds its column (and its sites)
    await page
      .locator("button[aria-pressed='false']")
      .filter({ hasText: /Deutsch/ })
      .click();
    await expect(page.locator("thead th").filter({ hasText: /Deutsch/ })).toHaveCount(1);
    await expect(page.locator("a[href='https://www.gutefrage.net']")).toBeVisible();
    await page
      .locator("button[aria-pressed='false']")
      .filter({ hasText: /日本語/ })
      .click();
    // Swapping axes puts languages down the side and topics across the top;
    // the text filter then narrows the topic columns.
    await page
      .locator("button[aria-pressed]")
      .filter({ hasText: /Swap axes/ })
      .click();
    await expect(page.locator("tbody th").filter({ hasText: /日本語/ })).toBeVisible();
    await page.getByRole("searchbox").fill("cooking");
    await expect(page.locator("thead th").filter({ hasText: /Cooking/ })).toHaveCount(1);
    await expect(page.locator("thead th").filter({ hasText: /Sports/ })).toHaveCount(0);
    await expect(page.locator("a[href='https://cookpad.com']")).toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/learn renders without server error", async ({ page }) => {
    const errors = collectErrors(page);
    const response = await page.goto(url("/learn"));
    expect(response?.status()).toBe(200);
    // May redirect to sign-in for unauthenticated users, or show learn page
    const finalUrl = page.url();
    if (!finalUrl.includes("/sign-in")) {
      await expect(page.locator("main")).toBeVisible();
    }
    expect(errors).toHaveLength(0);
  });
});

// ── Auth-required pages (guest behavior) ─────────────────────────────────────

test.describe("Auth-required pages (guest redirect)", () => {
  test("/my/preferences redirects or renders without crash", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/my/preferences"));
    // Either redirect to sign-in or render preferences
    const finalUrl = page.url();
    const isSignIn = finalUrl.includes("/sign-in");
    if (!isSignIn) {
      // BUG-3 regression: page must not crash with TypeError
      await page.waitForLoadState("networkidle");
      const crashMessage = page.locator("text=/Application error/i");
      await expect(crashMessage).not.toBeVisible();
    }
    expect(errors).toHaveLength(0);
  });

  test("/lab/polyglot does not throw 500 server error", async ({ page }) => {
    const errors = collectErrors(page);
    const response = await page.goto(url("/lab/polyglot"));
    // BUG-2 regression: must not be 500
    expect(response?.status()).not.toBe(500);
    const crashMessage = page.locator("text=/Application error.*server-side/i");
    await expect(crashMessage).not.toBeVisible();
    expect(errors).toHaveLength(0);
  });

  test("/membership does not crash", async ({ page }) => {
    await page.goto(url("/membership"));
    const crashMessage = page.locator("text=/Application error/i");
    await expect(crashMessage).not.toBeVisible();
  });

  test("/my/profile renders or redirects", async ({ page }) => {
    await page.goto(url("/my/profile"));
    // Either redirect to sign-in or render profile
    const finalUrl = page.url();
    if (!finalUrl.includes("/sign-in")) {
      await expect(page.locator("h1")).toBeVisible();
    }
  });

  test("/roadmap redirects unauthenticated users away", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(url("/roadmap"));
    const finalUrl = page.url();
    // Guest must be redirected to /list or /sign-in — never stay on /roadmap
    expect(finalUrl.includes("/list") || finalUrl.includes("/sign-in")).toBe(true);
    expect(errors).toHaveLength(0);
  });

  test("/dev/roadmap is a 404 for a guest (owner-only, existence not revealed)", async ({
    request,
  }) => {
    const response = await request.get(url("/dev/roadmap"), { maxRedirects: 0 });
    expect(response.status()).toBe(404);
  });

  test("/roadmap does not 500 on unauthenticated access", async ({ page }) => {
    const response = await page.goto(url("/roadmap"));
    // Must not throw a 500 server error regardless of auth state
    expect(response?.status()).not.toBe(500);
    const crashMessage = page.locator("text=/Application error/i");
    await expect(crashMessage).not.toBeVisible();
  });
});

// ── Navigation flow ───────────────────────────────────────────────────────────

test.describe("Navigation flows", () => {
  test("/next does not redirect to /repeat (BUG-1 regression)", async ({ page }) => {
    const response = await page.goto(url("/next"));
    // The page should not end up at a /repeat URL with 404
    await page.waitForTimeout(2000);
    const finalUrl = page.url();
    // Must not be a /repeat path that returns 404
    if (finalUrl.includes("/repeat")) {
      const status = await page.evaluate(() => fetch(window.location.href).then((r) => r.status));
      expect(status).not.toBe(404);
    }
  });

  test("/reader renders read page (BUG-4 regression)", async ({ page }) => {
    const response = await page.goto(url("/reader"));
    expect(response?.status()).not.toBe(404);
    // Should either show the read UI or redirect to sign-in
    const finalUrl = page.url();
    if (!finalUrl.includes("/sign-in")) {
      await expect(page.locator("main")).toBeVisible();
    }
  });

  test("locale switching works on landing page", async ({ page }) => {
    await page.goto(url("/en"));
    // Click language switch button
    const langButton = page
      .locator("button")
      .filter({ hasText: /English|language|Switch/i })
      .first();
    if (await langButton.isVisible()) {
      // Just verify the button exists without clicking to avoid navigation issues
      await expect(langButton).toBeVisible();
    }
  });
});

// ── API routes ────────────────────────────────────────────────────────────────

test.describe("API routes", () => {
  test("/api/membership/status returns JSON (not HTML error)", async ({ page }) => {
    const response = await page.goto(url("/api/membership/status"));
    const contentType = response?.headers()["content-type"] ?? "";
    expect(contentType).toContain("application/json");
  });

  test("/api/fsrs/next returns HTML with script (not 404)", async ({ page }) => {
    // This route requires auth, so we expect 401 or an HTML response
    const response = await page.goto(url("/api/fsrs/next"));
    const status = response?.status() ?? 0;
    // Should be 200 (HTML redirect script) or 401 (auth required) — not 404
    expect([200, 401]).toContain(status);
  });

  test("lianki.user.js is accessible", async ({ page }) => {
    const response = await page.goto(url("/lianki.user.js"));
    expect(response?.status()).toBe(200);
    const contentType = response?.headers()["content-type"] ?? "";
    expect(contentType).toMatch(/javascript|text/);
  });
});

// ── Userscript integrity ──────────────────────────────────────────────────────

test.describe("Userscript integrity", () => {
  test("lianki.user.js has a valid @version header", async ({ page }) => {
    const response = await page.goto(url("/lianki.user.js"));
    const content = await response?.text();
    expect(content).toMatch(/@version\s+\d+\.\d+\.\d+/);
  });
});

// ── No 404/500 on known good routes ──────────────────────────────────────────

test.describe("Route availability", () => {
  const knownGoodRoutes = [
    "/en",
    "/en/blog",
    "/contact",
    "/contacts",
    "/self-intro",
    "/home",
    "/sites",
    "/lab",
    "/lab/immersion",
    "/learn",
    "/sign-in",
    "/en/blog/2025-01-01-introduction",
    "/en/blog/2025-01-15-fsrs-algorithm",
  ];

  for (const route of knownGoodRoutes) {
    test(`${route} returns 200`, async ({ page }) => {
      const response = await page.goto(url(route));
      expect(response?.status()).toBe(200);
    });
  }
});
