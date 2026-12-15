// Covers handleStt's defaults no other suite reaches: the default logger (used
// when the caller passes no `log`) and the both-models-failed path.
import { describe, expect, spyOn, test } from "bun:test";
import { handleStt } from "@/lib/stt-handler";

describe("handleStt default logger", () => {
  test("logs an unsupported type as one JSON line on the console", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await handleStt(
        new Request("https://lianki.com/api/stt", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "x",
        }),
        {
          user: { id: "u1" },
          owner: false,
          transcribe: async () => ({ text: "" }),
          limit: () => ({ allowed: true, retryAfterMs: 0 }),
        },
      );
      expect(res.status).toBe(415);
      expect(JSON.parse(String(spy.mock.calls[0][0]))).toEqual({
        msg: "debug.stt.unsupported",
        mime: "text/plain",
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("handleStt provider failure", () => {
  test("both models failing answers 502 transcription-failed", async () => {
    const logs: unknown[] = [];
    const res = await handleStt(
      new Request("https://lianki.com/api/stt", {
        method: "POST",
        headers: { "content-type": "audio/webm" },
        body: new Uint8Array([1, 2, 3]),
      }),
      {
        user: { id: "u1" },
        owner: false,
        transcribe: async () => {
          throw new Error("down");
        },
        limit: () => ({ allowed: true, retryAfterMs: 0 }),
        log: (o) => logs.push(o),
      },
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "transcription-failed" });
    expect(logs.length).toBeGreaterThan(0);
  });
});
