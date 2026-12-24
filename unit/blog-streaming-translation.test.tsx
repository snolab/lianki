// The blog's machine translation in the browser (app/[locale]/blog/StreamingTranslation.tsx).
// It once left a signed-in reader on a blank post with a blinking caret for as
// long as /api/translate's body stayed open. Now: the English post shows until
// the first words arrive, and a stall, an error or an empty answer ends on the
// "couldn't translate" line above the English post.
import { afterAll, describe, expect, it } from "bun:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { stubGlobals } from "./support/globals";

const win = new Window({ url: "https://lianki.com/zh/blog/a-post" });
type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
let fetchImpl: Fetch = () => Promise.reject(new Error("no fetch set"));
const fetched: string[] = [];
const restore = stubGlobals({
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: (url: string, init?: { signal?: AbortSignal }) => {
    fetched.push(url);
    return fetchImpl(url, init);
  },
});
const quiet = console.warn;
console.warn = () => {};
afterAll(() => {
  console.warn = quiet;
  restore();
});

const { createRoot } = await import("react-dom/client");
const { StreamingTranslation, cleanTranslation } =
  await import("@/app/[locale]/blog/StreamingTranslation");

const MESSAGES = { errSignIn: "SIGN IN", errRate: "TOO MANY", errFailed: "FAILED" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A body that sends `chunks` and then stays open until the request is aborted. */
function openBody(signal: AbortSignal | undefined, chunks: string[] = []) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const t of chunks) c.enqueue(new TextEncoder().encode(t));
      signal?.addEventListener("abort", () =>
        c.error(new DOMException("The operation was aborted.", "AbortError")),
      );
    },
  });
}

async function mount(props: { stallMs?: number; original?: boolean } = {}) {
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <StreamingTranslation
        locale="zh"
        slug="a-post"
        messages={MESSAGES}
        stallMs={props.stallMs ?? 5_000}
        original={props.original === false ? undefined : <article>ENGLISH POST</article>}
        waitingNotice={<p>TRANSLATING</p>}
        failedNotice={<p>UNTRANSLATED</p>}
      />,
    ),
  );
  const text = () => host.textContent ?? "";
  return {
    text,
    settle: (ms = 0) => act(async () => void (await sleep(ms))),
    unmount: () => act(async () => root.unmount()),
  };
}

describe("cleanTranslation", () => {
  it("drops the fence the model adds and the frontmatter", () => {
    expect(cleanTranslation("```markdown\n---\ntitle: 标题\n---\n正文\n```")).toBe("正文");
  });
  it("shows nothing for a frontmatter still streaming in", () => {
    expect(cleanTranslation("---\ntitle: 标")).toBe("");
  });
  it("leaves a body without frontmatter alone", () => {
    expect(cleanTranslation("# 标题\n\n正文")).toBe("# 标题\n\n正文");
  });
});

describe("StreamingTranslation", () => {
  it("asks for this post in this language", async () => {
    fetchImpl = () => new Promise(() => {});
    const view = await mount();
    expect(fetched.at(-1)).toBe("/api/translate?slug=a-post&locale=zh");
    await view.unmount();
  });

  it("shows the English post while waiting, then the translation as it streams", async () => {
    let send = (_t: string) => {};
    let end = () => {};
    fetchImpl = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            send = (t) => c.enqueue(new TextEncoder().encode(t));
            end = () => c.close();
          },
        }),
      );
    const view = await mount();
    await view.settle();
    expect(view.text()).toContain("TRANSLATING");
    expect(view.text()).toContain("ENGLISH POST");

    // Only frontmatter so far: still the English post.
    await act(async () => send("---\ntitle: 标题\n"));
    await view.settle(5);
    expect(view.text()).toContain("ENGLISH POST");

    await act(async () => send("---\n这是翻译"));
    await view.settle(5);
    expect(view.text()).toContain("这是翻译");
    expect(view.text()).not.toContain("ENGLISH POST");
    expect(view.text()).toContain("▊");

    await act(async () => end());
    await view.settle(5);
    expect(view.text()).toContain("这是翻译");
    expect(view.text()).not.toContain("▊");
    await view.unmount();
  });

  it("gives up when nothing arrives for stallMs, and shows the English post", async () => {
    let signal: AbortSignal | undefined;
    fetchImpl = async (_u, init) => {
      signal = init?.signal;
      return new Response(openBody(init?.signal));
    };
    const view = await mount({ stallMs: 40 });
    await view.settle(300);
    expect(signal?.aborted).toBe(true);
    expect(view.text()).toContain("FAILED");
    expect(view.text()).toContain("UNTRANSLATED");
    expect(view.text()).toContain("ENGLISH POST");
    await view.unmount();
  });

  it("gives up on a stall after the first words too", async () => {
    fetchImpl = async (_u, init) => new Response(openBody(init?.signal, ["半句"]));
    const view = await mount({ stallMs: 250 });
    await view.settle(20);
    expect(view.text()).toContain("半句");
    await view.settle(600);
    expect(view.text()).toContain("FAILED");
    expect(view.text()).toContain("ENGLISH POST");
    await view.unmount();
  });

  it("gives up when the request itself never answers", async () => {
    fetchImpl = (_u, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        ),
      );
    const view = await mount({ stallMs: 40 });
    await view.settle(300);
    expect(view.text()).toContain("FAILED");
    await view.unmount();
  });

  it("names the refusal: signed out, too many, anything else", async () => {
    for (const [status, line] of [
      [401, "SIGN IN"],
      [429, "TOO MANY"],
      [402, "FAILED"],
    ] as const) {
      fetchImpl = async () => new Response("no", { status });
      const view = await mount();
      await view.settle(5);
      expect(view.text()).toContain(line);
      expect(view.text()).toContain("ENGLISH POST");
      await view.unmount();
    }
  });

  it("fails on a body that ends with no text, or errors", async () => {
    for (const body of [
      "",
      new ReadableStream<Uint8Array>({ start: (c) => c.error(new Error("upstream")) }),
    ]) {
      fetchImpl = async () => new Response(body);
      const view = await mount();
      await view.settle(5);
      expect(view.text()).toContain("FAILED");
      expect(view.text()).toContain("ENGLISH POST");
      await view.unmount();
    }
  });

  it("fails on a response with no body", async () => {
    fetchImpl = async () => new Response(null);
    const view = await mount();
    await view.settle(5);
    expect(view.text()).toContain("FAILED");
    await view.unmount();
  });

  it("shows only the error line when there is no English post to fall back to", async () => {
    // A refusal whose body can't even be read still ends on the error line.
    fetchImpl = async () =>
      new Response(new ReadableStream({ start: (c) => c.error(new Error("reset")) }), {
        status: 500,
      });
    const view = await mount({ original: false });
    await view.settle(5);
    expect(view.text()).toBe("⚠ FAILED");
    await view.unmount();
  });

  it("stops the request when the reader leaves, without an error", async () => {
    let signal: AbortSignal | undefined;
    fetchImpl = async (_u, init) => {
      signal = init?.signal;
      return new Response(openBody(init?.signal));
    };
    const view = await mount();
    await view.settle(5);
    await view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
