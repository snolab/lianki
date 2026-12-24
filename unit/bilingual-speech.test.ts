import { describe, expect, test } from "bun:test";
import {
  bilingualEnglishParts,
  isBilingualEnglishList,
  localAvaEnhanced,
  playBilingualBrowserUtterance,
} from "@/lib/words/bilingual-speech";
import { dropForeignParens, shownOffset } from "@/lib/words/foreign-parens";
import { sayParts } from "@/lib/words/say-parts";

describe("fixed bilingual English listening", () => {
  const pace = {
    term: "pace",
    back: "n. 速度；步速；v. 控制节奏",
    ex: "I couldn't keep pace with her (at first).",
    exTr: "刚开始我跟不上她的步子。",
  };

  test("uses the source tag and language, not a list label or Chinese text", () => {
    expect(isBilingualEnglishList("import:bilingual:abc", "en")).toBe(true);
    expect(isBilingualEnglishList("import:bilingual:abc", "en-US")).toBe(true);
    expect(isBilingualEnglishList("import:bilingual:abc", "ja")).toBe(false);
    expect(isBilingualEnglishList("import:abc", "en")).toBe(false);
    expect(isBilingualEnglishList(null, "en")).toBe(false);
  });

  test("reads the headword and the complete example, not either Chinese field", () => {
    expect(bilingualEnglishParts(pace, "en")).toEqual([
      { kind: "word", text: "pace", lang: "en", bilingualEnglish: true },
      {
        kind: "example",
        text: "I couldn't keep pace with her (at first).",
        lang: "en",
        bilingualEnglish: true,
      },
    ]);
    expect(bilingualEnglishParts({ term: "atmosphere" }, "en")).toEqual([
      { kind: "word", text: "atmosphere", lang: "en", bilingualEnglish: true },
    ]);
  });

  test("keeps English notes but skips Chinese parenthetical translations in playback", () => {
    expect(
      bilingualEnglishParts(
        { term: "pace", ex: "I kept pace (at first). （一开始跟上了。）" },
        "en",
      ).map(({ text }) => text),
    ).toEqual(["pace", "I kept pace (at first)."]);
  });

  test("maps spoken offsets back to the displayed example across omitted translations", () => {
    const shown = "Go (走) now (现在) home.";
    const { text, cut } = dropForeignParens(shown, "en");
    expect(text).toBe("Go now home.");
    expect(shownOffset(0, cut)).toBe(0);
    expect(shownOffset(text.indexOf("now"), cut)).toBe(shown.indexOf("now"));
    expect(shownOffset(text.indexOf("home"), cut)).toBe(shown.indexOf("home"));
    expect(shownOffset(text.length, cut)).toBe(shown.length);
    expect(shownOffset(3, [])).toBe(3);
  });

  test("an unrelated list retains its usual example and Chinese meaning", () => {
    expect(sayParts(pace, "en", false, "zh", false).map(({ kind }) => kind)).toEqual([
      "word",
      "example",
      "meaning",
    ]);
  });

  test("chooses only an actually enumerated, local en-US Ava Enhanced", () => {
    const v = (name: string, lang: string, localService = true, voiceURI = "") => ({
      name,
      lang,
      localService,
      voiceURI,
    });
    const enhanced = v("Ava (Enhanced)", "en_US");
    const wrong = [
      v("Ava", "en-US"),
      v("Ava (Enhanced)", "en-GB"),
      v("Ava (Enhanced)", "en-US", false),
    ];
    expect(localAvaEnhanced(wrong)).toBeUndefined();
    expect(localAvaEnhanced([...wrong, enhanced])).toBe(enhanced);
    const appleId = v("Ava", "en-US", true, "com.apple.voice.enhanced.en-US.Ava");
    expect(localAvaEnhanced([appleId])).toBe(appleId);
  });
});

type U = Pick<SpeechSynthesisUtterance, "onstart" | "onend" | "onerror">;
function rig(speak = () => {}, retryAfterStart = true) {
  const u: U = { onstart: null, onend: null, onerror: null };
  let current = true;
  let timer: (() => void) | undefined;
  const calls: string[] = [];
  playBilingualBrowserUtterance(u, {
    speak,
    current: () => current,
    start: () => calls.push("start"),
    done: (played) => calls.push(played ? "done" : "unplayed"),
    retryAfterStart,
    fallback: (pending) => calls.push(pending ? "cancel+fallback" : "fallback"),
    arm: (fn) => (timer = fn),
    disarm: () => (timer = undefined),
  });
  const emit = (event: keyof U, error?: string) =>
    Reflect.apply(u[event]!, u, [error ? { error } : {}]);
  return { emit, calls, timeout: () => timer?.(), cut: () => (current = false) };
}

describe("bilingual browser speech", () => {
  test("end after a start settles once even if another terminal event arrives", () => {
    const r = rig();
    r.emit("onstart");
    r.emit("onend");
    r.emit("onerror", "synthesis-failed");
    expect(r.calls).toEqual(["start", "done"]);
  });

  test.each(["synthesis-failed", "interrupted", "canceled"])(
    "a current Safari %s after onstart retries the complete part once",
    (failure) => {
      const r = rig();
      r.emit("onstart");
      r.emit("onerror", failure);
      r.emit("onend");
      r.timeout();
      expect(r.calls).toEqual(["start", "fallback"]);
    },
  );

  test("failure after starting a headword advances, without repeating the word", () => {
    const r = rig(() => {}, false);
    r.emit("onstart");
    r.emit("onerror", "interrupted");
    expect(r.calls).toEqual(["start", "unplayed"]);
  });

  test("a stale aborted utterance cannot start a fallback or alter the next row", () => {
    const r = rig();
    r.emit("onstart");
    r.cut();
    r.emit("onerror", "canceled");
    r.emit("onend");
    expect(r.calls).toEqual(["start"]);
  });

  test("no start, silent early end, and synchronous engine rejection all settle", () => {
    const timeout = rig();
    timeout.timeout();
    timeout.emit("onerror", "canceled");
    expect(timeout.calls).toEqual(["cancel+fallback"]);
    const ended = rig();
    ended.emit("onend");
    expect(ended.calls).toEqual(["fallback"]);
    expect(
      rig(() => {
        throw new Error("unavailable");
      }).calls,
    ).toEqual(["cancel+fallback"]);
  });
});
