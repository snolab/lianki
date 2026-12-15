import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import dictionary from "../../app/(app)/self-intro/page.content";
import { launchSilent, newSilentContext } from "./silent.mjs";

// Exercise the real component with renderable translation nodes, which have
// a string .value but no .replace method. Import and provider calls are outside
// this regression: translations/TTS are fulfilled locally, with no credentials.
async function main() {
  const root = resolve(import.meta.dir, "../..");
  const dir = await mkdtemp(join(tmpdir(), "self-intro-labels-"));
  const entry = join(dir, "entry.tsx");
  let browser: Awaited<ReturnType<typeof launchSilent>> | undefined;
  try {
    await Bun.write(
      entry,
      `
      import React from ${JSON.stringify(join(root, "node_modules/react/index.js"))};
      import { createRoot } from ${JSON.stringify(join(root, "node_modules/react-dom/client.js"))};
      import SelfIntroClient from ${JSON.stringify(join(root, "app/(app)/self-intro/SelfIntroClient.tsx"))};
      createRoot(document.getElementById("app")).render(React.createElement(SelfIntroClient));
    `,
    );
    const built = await Bun.build({
      entrypoints: [entry],
      target: "browser",
      plugins: [
        {
          name: "self-intro-label-fixtures",
          setup(build) {
            build.onResolve({ filter: /^next-intlayer$/ }, () => ({
              path: "labels",
              namespace: "fixture",
            }));
            build.onResolve({ filter: /^\.\/ImportStep$/ }, () => ({
              path: "import",
              namespace: "fixture",
            }));
            build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
              loader: "js",
              contents:
                path === "import"
                  ? "export default function ImportStep() { return null; }"
                  : `
              import React from ${JSON.stringify(join(root, "node_modules/react/index.js"))};
              const raw = ${JSON.stringify(dictionary.content)};
              function nodes(value) {
                if (!value || typeof value !== "object") return value;
                if (value.nodeType === "translation") {
                  const text = value.translation.en;
                  return { ...React.createElement(React.Fragment, null, text), value: text };
                }
                return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, nodes(v)]));
              }
              export const useIntlayer = () => nodes(raw);
            `,
            }));
          },
        },
      ],
    });
    assert.equal(built.success, true);
    browser = await launchSilent(chromium);
    const context = await newSilentContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", async (route) => {
      if (route.request().url().endsWith("/api/self-intro/translate")) {
        await route.fulfill({ json: { translatedText: "A test sentence." } });
      } else if (route.request().url().endsWith("/api/self-intro/tts")) {
        await route.fulfill({ contentType: "audio/wav", body: Buffer.alloc(0) });
      } else {
        await route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' });
      }
    });
    await page.goto("http://localhost:3219/self-intro");
    await page.addScriptTag({ content: await built.outputs[0].text() });
    await page.getByRole("button", { name: "English English", exact: true }).click();
    await page.getByRole("heading", { name: "Learning: English (English)", exact: true }).waitFor();
    assert.ok((await page.locator("body").innerText()).includes("1 of 6"));
    for (let i = 0; i < 6; i++) {
      await page.getByRole("textbox").fill(`answer ${i + 1}`);
      await page.getByRole("button", { name: "Generate", exact: true }).click();
      await page
        .getByRole("button", { name: i < 5 ? "Next Question" : "Review All", exact: true })
        .click();
    }
    assert.ok((await page.locator("body").innerText()).includes("Your answer: answer 1"));
    assert.ok((await page.locator("body").innerText()).includes("Your answer: answer 6"));
    assert.deepEqual(errors, []);
    console.log(
      "PASS: language selection, six question labels and review answer labels; no page errors.",
    );
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
}
await main();
