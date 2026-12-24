import { describe, expect, test } from "bun:test";
import { meaningLang, meaningText, prefetchOrder, sayParts } from "@/lib/words/say-parts";
import { createSequencer, rowReading } from "@/lib/words/sequence";

describe("sayParts", () => {
  test("word, then example, then meaning (the row's order), each in its own language", () => {
    expect(
      sayParts(
        { term: "maison", back: "house, home; household", ex: "Ma maison est grande." },
        "fr",
        false,
        "zh",
      ),
    ).toEqual([
      { kind: "word", text: "maison", lang: "fr" },
      { kind: "example", text: "Ma maison est grande.", lang: "fr" },
      { kind: "meaning", text: "house", lang: "en" },
    ]);
  });

  test("a missing example or meaning is left out", () => {
    expect(sayParts({ term: "ich", back: "I (pronoun)" }, "de", false, "en")).toEqual([
      { kind: "word", text: "ich", lang: "de" },
      { kind: "meaning", text: "I", lang: "en" },
    ]);
    expect(sayParts({ term: "ich", back: "", ex: "Ich bin." }, "de", false, "en")).toEqual([
      { kind: "word", text: "ich", lang: "de" },
      { kind: "example", text: "Ich bin.", lang: "de" },
    ]);
  });

  test("mixed-language example splits runs at every script switch with adjacent punctuation", () => {
    expect(
      sayParts(
        { term: "islog", back: "记录日志", ex: "We log each event. (我们记录每个事件。)" },
        "en",
        false,
        "zh",
        false, // keep the parenthetical: this checks the script split, not the skip
      ),
    ).toEqual([
      { kind: "word", text: "islog", lang: "en" },
      { kind: "example", text: "We log each event.", lang: "en" },
      { kind: "example", text: "我们记录每个事件。", lang: "zh" },
      { kind: "meaning", text: "记录日志", lang: "zh" },
    ]);

    expect(
      sayParts(
        { term: "t", back: "", ex: "Use 中文 then continue in English." },
        "en",
        false,
        "zh",
      ).filter((p) => p.kind === "example"),
    ).toEqual([
      { kind: "example", text: "Use", lang: "en" },
      { kind: "example", text: "中文", lang: "zh" },
      { kind: "example", text: "then continue in English.", lang: "en" },
    ]);

    expect(
      sayParts({ term: "t", back: "", ex: "我喜欢它。 I like it." }, "zh", false, "zh").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([
      { kind: "example", text: "我喜欢它。", lang: "zh" },
      { kind: "example", text: "I like it.", lang: "en" },
    ]);

    expect(
      sayParts({ term: "t", back: "", ex: "Say (hello 世界) now." }, "en", false, "zh").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([
      { kind: "example", text: "Say (hello", lang: "en" },
      { kind: "example", text: "世界)", lang: "zh" },
      { kind: "example", text: "now.", lang: "en" },
    ]);

    expect(
      sayParts({ term: "t", back: "", ex: "I don't drink l'eau." }, "en", false, "zh").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([{ kind: "example", text: "I don't drink l'eau.", lang: "en" }]);

    expect(
      sayParts({ term: "t", back: "", ex: "I don’t know." }, "en", false, "en").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([{ kind: "example", text: "I don’t know.", lang: "en" }]);

    expect(
      sayParts(
        { term: "t", back: "", ex: "Xin chào, tiếng Việt rất đẹp." },
        "vi",
        false,
        "en",
      ).filter((p) => p.kind === "example"),
    ).toEqual([{ kind: "example", text: "Xin chào, tiếng Việt rất đẹp.", lang: "vi" }]);

    expect(
      sayParts(
        { term: "t", back: "", ex: "tie\u0302\u0301ng Vie\u0323\u0302t" },
        "vi",
        false,
        "en",
      ).filter((p) => p.kind === "example"),
    ).toEqual([{ kind: "example", text: "tie\u0302\u0301ng Vie\u0323\u0302t", lang: "vi" }]);

    expect(
      sayParts({ term: "t", back: "", ex: "مرحبا hello" }, "ar", false, "en").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([
      { kind: "example", text: "مرحبا", lang: "ar" },
      { kind: "example", text: "hello", lang: "en" },
    ]);

    expect(
      sayParts({ term: "t", back: "", ex: "Say مرحبا العالم now." }, "en", false, "en").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([
      { kind: "example", text: "Say", lang: "en" },
      { kind: "example", text: "مرحبا العالم", lang: "ar" },
      { kind: "example", text: "now.", lang: "en" },
    ]);

    expect(
      sayParts({ term: "t", back: "", ex: "Say שלום now." }, "en", false, "en").filter(
        (p) => p.kind === "example",
      ),
    ).toEqual([
      { kind: "example", text: "Say", lang: "en" },
      { kind: "example", text: "שלום", lang: "he" },
      { kind: "example", text: "now.", lang: "en" },
    ]);
  });

  test("readingOnBack: the kana reading is the word; the meaning still follows", () => {
    expect(
      sayParts(
        { term: "外", reading: "そと; ほか", back: "outside, exterior; other", ex: "外は寒い。" },
        "ja",
        true,
        "ja",
      ).map((p) => [p.kind, p.text, p.lang]),
    ).toEqual([
      ["word", "そと", "ja"],
      ["example", "外は寒い。", "ja"],
      ["meaning", "outside", "en"],
    ]);
  });

  test("a meaning that is the word itself is not said twice", () => {
    expect(sayParts({ term: "/u/", back: "ou" }, "fr", false, "en")).toEqual([
      { kind: "word", text: "ou", lang: "fr" },
    ]);
  });

  test("meaningText keeps the first sense, without notes", () => {
    expect(meaningText("to be (copula); to exist")).toBe("to be");
    expect(meaningText("（書）本、書籍")).toBe("本");
    expect(meaningText("")).toBe("");
  });

  test("meaningLang reads the script; the UI settles Han", () => {
    expect(meaningLang("house", "zh")).toBe("en");
    expect(meaningLang("房子", "zh")).toBe("zh");
    expect(meaningLang("家", "ja-JP")).toBe("ja");
    expect(meaningLang("いえ", "en")).toBe("ja");
    expect(meaningLang("집", "en")).toBe("ko");
    expect(meaningLang("дом", "en")).toBe("ru");
  });

  test("prefetch order: words, then examples, then meanings", () => {
    const rows = [
      sayParts({ term: "a", back: "x", ex: "a!" }, "fr", false, "en"),
      sayParts({ term: "b", back: "y", ex: "b!" }, "fr", false, "en"),
    ];
    expect(prefetchOrder(rows).map((p) => p.text)).toEqual(["a", "b", "a!", "b!", "x", "y"]);
  });
});

/** A sequencer on fake timers; `say` records each part and holds its `done`. */
function rig() {
  const said: string[] = [];
  const pending: ((played: boolean) => void)[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  let cancels = 0;
  const seq = createSequencer<string>({
    say: (p, done) => {
      said.push(p);
      pending.push(done);
    },
    cancel: () => void cancels++,
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => {
      const i = timers.indexOf(t as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const tick = () => {
    const t = timers.shift()!;
    t.fn();
    return t.ms;
  };
  return { seq, said, pending, timers, tick, cancels: () => cancels };
}

describe("a shown row's reading (rowReading)", () => {
  test("off (the default): the row's info is read once, then silence", () => {
    const r = rig();
    r.seq.play(["word", "meaning", "example"], rowReading(false));
    expect(r.tick()).toBe(250);
    for (let i = 0; i < 3; i++) {
      r.pending[i](true);
      if (i < 2) r.tick();
    }
    expect(r.said).toEqual(["word", "meaning", "example"]);
    expect(r.timers).toHaveLength(0);
  });

  test("Read on a loop: it starts over until the next play or stop", () => {
    const r = rig();
    r.seq.play(["word", "meaning"], rowReading(true));
    r.tick();
    r.pending[0](true);
    r.tick();
    r.pending[1](true);
    expect(r.tick()).toBe(1200);
    expect(r.said).toEqual(["word", "meaning", "word"]);
    r.seq.stop(); // graded or left
    expect(r.timers).toHaveLength(0);
  });
});

describe("sequencer", () => {
  test("plays the parts in order, 150 ms apart, once", () => {
    const r = rig();
    r.seq.play(["word", "meaning", "example"]);
    expect(r.said).toEqual(["word"]);
    r.pending[0](true);
    expect(r.tick()).toBe(150);
    r.pending[1](false); // no voice for the meaning: the example still comes
    expect(r.tick()).toBe(150);
    expect(r.said).toEqual(["word", "meaning", "example"]);
    r.pending[2](true);
    expect(r.timers).toHaveLength(0);
  });

  test("another tap interrupts: the old word's late done does nothing", () => {
    const r = rig();
    r.seq.play(["a", "a-meaning"]);
    r.seq.play(["b", "b-meaning"]);
    expect(r.cancels()).toBe(2);
    r.pending[0](true); // "a" ended after the interrupt
    expect(r.timers).toHaveLength(0);
    r.pending[1](true);
    r.tick();
    expect(r.said).toEqual(["a", "b", "b-meaning"]);
  });

  test("stop clears the gap timer", () => {
    const r = rig();
    r.seq.play(["a", "b"]);
    r.pending[0](true);
    r.seq.stop();
    expect(r.timers).toHaveLength(0);
  });

  test("a loop starts over after a pause, and ends when nothing could play", () => {
    const r = rig();
    r.seq.play(["w", "e"], { loop: true, delayMs: 250 });
    expect(r.tick()).toBe(250);
    r.pending[0](true);
    r.tick();
    r.pending[1](true);
    r.pending[1](true); // a second done is ignored
    expect(r.tick()).toBe(1200);
    expect(r.said).toEqual(["w", "e", "w"]);
    r.pending[2](false);
    r.tick();
    r.pending[3](false);
    expect(r.timers).toHaveLength(0);
  });

  test("an empty list just stops", () => {
    const r = rig();
    r.seq.play([]);
    expect(r.said).toEqual([]);
    expect(r.cancels()).toBe(1);
  });

  // The owner (2026-10-30): a long-press reading goes on through a swipe.
  test("finish: a loop plays the pass it is in to its end, then stops", () => {
    const r = rig();
    r.seq.play(["w", "m", "e"], { loop: true, tag: "hold" });
    expect(r.seq.playing()).toBe("hold");
    r.pending[0](true);
    r.seq.finish(); // the finger lifts mid-pass: nothing is cut
    expect(r.cancels()).toBe(1); // only play()'s own stop
    r.tick();
    r.pending[1](true);
    r.tick();
    expect(r.said).toEqual(["w", "m", "e"]);
    expect(r.seq.playing()).toBe("hold");
    r.pending[2](true);
    expect(r.timers).toHaveLength(0); // no repeat
    expect(r.seq.playing()).toBeNull();
  });

  test("playing: the tag while it runs, null once stopped or replaced", () => {
    const r = rig();
    expect(r.seq.playing()).toBeNull();
    r.seq.play(["a"], { tag: "hold" });
    r.seq.play(["b"]);
    expect(r.seq.playing()).toBe("");
    r.pending[0](true); // the old sequence's late done
    expect(r.seq.playing()).toBe("");
    r.pending[1](true);
    expect(r.seq.playing()).toBeNull();
    r.seq.play(["c"], { tag: "hold" });
    r.seq.stop();
    expect(r.seq.playing()).toBeNull();
  });
});

test("a fixed English example preserves parentheses and leaves the separate translation silent", () => {
  const ex = "The package (A) arrived.";
  const parts = sayParts(
    { term: "package", back: "包裹", ex, exTr: "包裹到了。" },
    "en",
    false,
    "zh",
  );
  expect(parts.filter((p) => p.kind === "example")).toEqual([
    { kind: "example", lang: "en", text: ex },
  ]);
  expect(parts.some((p) => p.text === "包裹到了。")).toBe(false);
});
