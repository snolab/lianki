import { describe, expect, test } from "bun:test";
import {
  describeFocus,
  escapeForRegex,
  focusMatches,
  focusRegex,
  MAX_FOCUS_QUERY,
  makeFocus,
  parseFocus,
  serializeFocus,
  type Focus,
} from "@lianki/core/reviewFocus";

/**
 * Review focus — the per-device "only piano right now" filter.
 *
 * The rule has to be identical in three places (userscript picker, site, and
 * the server's next-due query), so it lives in one module and is pinned here.
 * A divergence shows up as the cloud handing you a card the local deck would
 * have filtered out, which is maddening to debug from the outside.
 */
const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const focus = (query: string, until: number | null = null): Focus => ({ query, until });

describe("parsing stored focus", () => {
  test("round-trips a focus", () => {
    const f = focus("piano", NOW + 3_600_000);
    expect(parseFocus(serializeFocus(f), NOW)).toEqual(f);
  });

  test("a lapsed focus reads as unset", () => {
    // The whole point of the expiry: a forgotten filter must not keep hiding
    // reviews, which looks exactly like "Lianki stopped giving me cards".
    expect(parseFocus(serializeFocus(focus("piano", NOW - 1)), NOW)).toBeNull();
  });

  test("until:null means keep until cleared", () => {
    expect(parseFocus(serializeFocus(focus("piano", null)), NOW)).toEqual(focus("piano", null));
  });

  test("junk, empty and whitespace-only queries read as unset", () => {
    for (const raw of [null, undefined, "", "not json", "{}", '{"query":"   "}', "[]"]) {
      expect(parseFocus(raw, NOW)).toBeNull();
    }
  });

  test("a query is trimmed, so a stray space is not a different filter", () => {
    expect(parseFocus('{"query":"  piano  "}', NOW)?.query).toBe("piano");
  });
});

describe("making one", () => {
  test("defaults to a few hours rather than forever", () => {
    const f = makeFocus("piano", 4, NOW)!;
    expect(f.until).toBe(NOW + 4 * 3_600_000);
  });

  test("hours:null keeps it until cleared", () => {
    expect(makeFocus("piano", null, NOW)?.until).toBeNull();
  });

  test("an empty query makes nothing, rather than a filter matching everything", () => {
    expect(makeFocus("   ", 4, NOW)).toBeNull();
  });
});

describe("matching a card", () => {
  const piano = { url: "https://www.youtube.com/watch?v=abc", title: "Piano tutorial: Chopin" };
  const rust = { url: "https://doc.rust-lang.org/book/ch04", title: "Ownership" };

  test("no focus matches everything", () => {
    expect(focusMatches(null, rust)).toBe(true);
  });

  test("matches the title, case-insensitively", () => {
    expect(focusMatches(focus("piano"), piano)).toBe(true);
    expect(focusMatches(focus("PIANO"), piano)).toBe(true);
    expect(focusMatches(focus("piano"), rust)).toBe(false);
  });

  test("matches the url too, so a domain or channel slug works as a filter", () => {
    expect(focusMatches(focus("youtube"), piano)).toBe(true);
    expect(focusMatches(focus("rust-lang"), rust)).toBe(true);
  });

  test("every term must appear — 'piano chopin', not 'piano OR chopin'", () => {
    expect(focusMatches(focus("piano chopin"), piano)).toBe(true);
    expect(focusMatches(focus("piano mozart"), piano)).toBe(false);
  });

  test("a card with no title is still matchable by url", () => {
    expect(focusMatches(focus("youtube"), { url: "https://youtube.com/x", title: null })).toBe(
      true,
    );
    expect(focusMatches(focus("piano"), { url: "https://youtube.com/x" })).toBe(false);
  });
});

describe("the server-side regex agrees with the client", () => {
  const cases: Array<[string, { url: string; title: string }, boolean]> = [
    ["piano", { url: "https://yt.test/1", title: "Piano tutorial" }, true],
    ["piano", { url: "https://yt.test/1", title: "Guitar tutorial" }, false],
    ["piano chopin", { url: "https://yt.test/1", title: "Piano: Chopin nocturne" }, true],
    ["piano mozart", { url: "https://yt.test/1", title: "Piano: Chopin nocturne" }, false],
    ["yt.test", { url: "https://yt.test/1", title: "anything" }, true],
  ];

  test("same verdict for every case", () => {
    for (const [q, card, expected] of cases) {
      const f = focus(q);
      expect(focusMatches(f, card)).toBe(expected);
      // The server applies the regex to url and title together, as the client
      // concatenates them.
      expect(focusRegex(f).test(`${card.url} ${card.title}`)).toBe(expected);
    }
  });

  test("regex metacharacters in a query are literal", () => {
    // "c++" must not blow up or match everything.
    expect(escapeForRegex("c++")).toBe("c\\+\\+");
    const f = focus("c++");
    expect(focusMatches(f, { url: "x", title: "learning c++ today" })).toBe(true);
    expect(() => focusRegex(f)).not.toThrow();
    expect(focusRegex(f).test("learning c++ today")).toBe(true);
    expect(focusRegex(f).test("learning rust today")).toBe(false);
  });
});

describe("describing it", () => {
  test("says what is on and how long is left", () => {
    expect(describeFocus(null)).toBe("off");
    expect(describeFocus(focus("piano", null), NOW)).toMatch(/piano.*until cleared/);
    expect(describeFocus(focus("piano", NOW + 30 * 60_000), NOW)).toMatch(/30m left/);
    expect(describeFocus(focus("piano", NOW + 3 * 3_600_000), NOW)).toMatch(/3h left/);
  });
});

describe("focusRegex cost", () => {
  test("is anchored, spans newlines, and stays cheap on a long query that misses", () => {
    const re = focusRegex({ query: "piano chopin", until: null });
    expect(re.test("Chopin nocturne — piano")).toBe(true);
    expect(re.test("line1\nPiano and chopin")).toBe(true);
    expect(re.test("piano only")).toBe(false);
    const long = parseFocus(JSON.stringify({ query: `${"a ".repeat(500)}zz`, until: null }));
    expect(long!.query.length).toBeLessThanOrEqual(MAX_FOCUS_QUERY);
    const t = performance.now();
    focusRegex(long!).test("b".repeat(5000));
    expect(performance.now() - t).toBeLessThan(50);
  });
});
