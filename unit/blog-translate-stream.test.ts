// /api/translate's body (lib/blog-translate-stream.ts): text passes through,
// and a model error, an abort or an empty answer errors the body, so the blog
// page shows the English post instead of a blank one (it once sat on an empty
// 200 that textStream had made out of a failed call).
import { describe, expect, it } from "bun:test";
import { relayTranslation, type TranslatePart } from "@/lib/blog-translate-stream";

async function* parts(...list: TranslatePart[]): AsyncIterable<TranslatePart> {
  for (const p of list) yield p;
}

function hooks() {
  const seen = {
    finished: [] as string[],
    settled: [] as boolean[],
    errors: [] as unknown[],
    cancelled: 0,
  };
  return {
    seen,
    hooks: {
      finish: async (t: string) => void seen.finished.push(t),
      settle: async (failed: boolean) => void seen.settled.push(failed),
      onError: (e: unknown) => void seen.errors.push(e),
      cancel: () => void seen.cancelled++,
    },
  };
}

/** The body as text, or the error it ended with. */
async function read(body: ReadableStream<Uint8Array>) {
  try {
    return { text: await new Response(body).text() };
  } catch (error) {
    return { error };
  }
}

describe("relayTranslation", () => {
  it("passes the text through, finishes with all of it, settles as charged", async () => {
    const { seen, hooks: h } = hooks();
    const body = relayTranslation(
      parts(
        { type: "start" },
        { type: "reasoning-delta" },
        { type: "text-delta", text: "# 标题\n" },
        { type: "text-delta", text: "正文" },
        { type: "finish" },
      ),
      h,
    );
    expect(await read(body)).toEqual({ text: "# 标题\n正文" });
    expect(seen.finished).toEqual(["# 标题\n正文"]);
    expect(seen.settled).toEqual([false]);
    expect(seen.errors).toEqual([]);
  });

  it("errors the body when the model fails, after the text so far", async () => {
    const { seen, hooks: h } = hooks();
    const boom = new Error("Unauthorized");
    const body = relayTranslation(
      parts({ type: "text-delta", text: "部分" }, { type: "error", error: boom }),
      h,
    );
    const reader = body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("部分");
    await expect(reader.read()).rejects.toBe(boom);
    expect(seen.errors).toEqual([boom]);
    expect(seen.finished).toEqual([]);
    expect(seen.settled).toEqual([true]);
  });

  it("errors the body when the model wrote nothing (only thought, say)", async () => {
    const { seen, hooks: h } = hooks();
    const got = await read(
      relayTranslation(parts({ type: "reasoning-delta" }, { type: "text-delta", text: " \n" }), h),
    );
    expect(String((got as { error: unknown }).error)).toContain("no text");
    expect(seen.finished).toEqual([]);
    expect(seen.settled).toEqual([true]);
  });

  it("errors the body on an abort", async () => {
    const { seen, hooks: h } = hooks();
    const got = await read(relayTranslation(parts({ type: "abort" }), h));
    expect(String((got as { error: unknown }).error)).toContain("aborted");
    expect(seen.settled).toEqual([true]);
  });

  it("stops the model when the reader goes away, and settles once", async () => {
    const { seen, hooks: h } = hooks();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    async function* slow(): AsyncIterable<TranslatePart> {
      yield { type: "text-delta", text: "一" };
      await gate;
      yield { type: "text-delta", text: "二" };
    }
    const reader = relayTranslation(slow(), h).getReader();
    await reader.read();
    await reader.cancel();
    expect(seen.cancelled).toBe(1);
    release();
    // The next enqueue fails on the cancelled body; that is a failure, settled once.
    await new Promise((r) => setTimeout(r, 0));
    expect(seen.settled).toEqual([true]);
    expect(seen.finished).toEqual([]);
  });

  it("works without a finish hook, and survives a settle that throws", async () => {
    const { seen, hooks: h } = hooks();
    const body = relayTranslation(parts({ type: "text-delta", text: "好" }), {
      ...h,
      finish: undefined,
      settle: async () => {
        throw new Error("D1 down");
      },
    });
    expect(await read(body)).toEqual({ text: "好" });
    expect(seen.errors).toEqual([]);
  });
});
