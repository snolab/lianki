// Covers two small defaults no other suite reaches: PcmHub's unsubscribe, and
// handleStt's default logger (used when the caller passes no `log`).
import { describe, expect, spyOn, test } from "bun:test";
import { PcmHub, Resampler, toMono } from "@/lib/meetings/pcm";
import { handleStt } from "@/lib/stt-handler";

describe("PcmHub unsubscribe", () => {
  test("the function on() returns removes that listener only", () => {
    const hub = new PcmHub();
    const got: string[] = [];
    const off = hub.on(() => got.push("a"));
    hub.on(() => got.push("b"));
    expect(hub.size).toBe(2);
    off();
    expect(hub.size).toBe(1);
    hub.emit({} as Parameters<PcmHub["emit"]>[0]);
    expect(got).toEqual(["b"]);
  });
});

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

describe("Resampler offset", () => {
  test("counts the 16 kHz samples emitted so far", () => {
    const r = new Resampler(48_000);
    expect(r.offset).toBe(0);
    r.push(new Float32Array(480));
    expect(r.offset).toBe(160);
  });
});

describe("toMono and a throwing listener", () => {
  test("averages channels; one listener throwing does not stop the next", () => {
    expect(Array.from(toMono([Float32Array.of(1, 0), Float32Array.of(0, 1)]))).toEqual([0.5, 0.5]);
    const hub = new PcmHub();
    let ran = false;
    hub.on(() => {
      throw new Error("boom");
    });
    hub.on(() => {
      ran = true;
    });
    hub.emit({} as Parameters<PcmHub["emit"]>[0]);
    expect(ran).toBe(true);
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
