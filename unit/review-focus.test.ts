import { describe, expect, test } from "bun:test";
import {
  describeFocus,
  escapeForRegex,
  focusMatches,
  focusTermRegexes,
  parseFocusInbox,
  MAX_FOCUS_QUERY,
  MAX_FOCUS_TERMS,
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
    // Review of #1193: the words split between url and title.
    ["piano jazz", { url: "https://yt.test/piano", title: "Jazz standards" }, true],
  ];

  test("same verdict for every case", () => {
    for (const [q, card, expected] of cases) {
      const f = focus(q);
      expect(focusMatches(f, card)).toBe(expected);
      // The server's rule: every word, each in the url or the title.
      const server = focusTermRegexes(f).every((re) => re.test(card.url) || re.test(card.title));
      expect(server).toBe(expected);
    }
  });

  test("regex metacharacters in a query are literal", () => {
    // "c++" must not blow up or match everything.
    expect(escapeForRegex("c++")).toBe("c\\+\\+");
    const f = focus("c++");
    expect(focusMatches(f, { url: "x", title: "learning c++ today" })).toBe(true);
    expect(() => focusTermRegexes(f)).not.toThrow();
    expect(focusTermRegexes(f)[0]!.test("learning c++ today")).toBe(true);
    expect(focusTermRegexes(f)[0]!.test("learning rust today")).toBe(false);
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

describe("what the server gets", () => {
  test("at most MAX_FOCUS_TERMS plain regexes, the query capped", () => {
    const long = parseFocus(JSON.stringify({ query: `${"a ".repeat(500)}zz`, until: null }));
    expect(long!.query.length).toBeLessThanOrEqual(MAX_FOCUS_QUERY);
    expect(focusTermRegexes(long!)).toHaveLength(MAX_FOCUS_TERMS);
    expect(focusTermRegexes({ query: "Piano", until: null })[0]!.test("PIANO")).toBe(true);
  });
});

describe("the site's inbox message", () => {
  test("set, explicit clear, or nothing at all", () => {
    expect(parseFocusInbox(null)).toBeNull();
    expect(parseFocusInbox("{bad")).toBeNull();
    expect(parseFocusInbox("{}")).toBeNull();
    expect(parseFocusInbox("null")).toBeNull();
    expect(parseFocusInbox('{"focus":null}')).toEqual({ focus: null });
    expect(parseFocusInbox('{"focus":{"query":"piano","until":null}}')).toEqual({
      focus: { query: "piano", until: null },
    });
    // A lapsed or empty focus is no message, not a clear.
    expect(parseFocusInbox('{"focus":{"query":"piano","until":1}}', 2)).toBeNull();
    expect(parseFocusInbox('{"focus":{"query":"","until":null}}')).toBeNull();
  });
});
