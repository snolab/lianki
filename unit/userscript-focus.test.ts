import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "bun:test";

/**
 * The per-device review focus, as wired into the userscript.
 *
 * The scope assertions are not pedantry. `drainFocusInbox()` is called from
 * `syncToSiteDB()`, a TOP-LEVEL function, while the focus helpers were first
 * written inside `main()`'s closure — a ReferenceError that would only surface
 * on lianki.com, at the moment the site tried to hand a focus over. An earlier
 * change to this file shipped exactly that shape of bug (a call placed where
 * its definition was not in scope) and crashed the userscript in a real
 * browser, so it is pinned here.
 */
const SRC = readFileSync(join(process.cwd(), "src/lianki.user.ts"), "utf-8");
const BUILT = readFileSync(join(process.cwd(), "public/lianki.user.js"), "utf-8");

describe("scope", () => {
  for (const fn of ["readFocus", "writeFocus", "drainFocusInbox"]) {
    it(`${fn} is declared at top level, where syncToSiteDB can see it`, () => {
      // Indentation is the scope here: two spaces means inside main().
      expect(SRC).toMatch(new RegExp(`^function ${fn}\\(`, "m"));
      expect(SRC).not.toMatch(new RegExp(`^  function ${fn}\\(`, "m"));
    });
  }

  it("writeFocus touches userscript storage only: the panel runs on other sites", () => {
    // Review of #1193: it used to mirror into the current website's localStorage.
    const body = SRC.slice(
      SRC.indexOf("function writeFocus("),
      SRC.indexOf("function drainFocusInbox("),
    );
    expect(body).toMatch(/GM_setValue/);
    expect(body).not.toMatch(/localStorage/);
  });

  it("only an explicit inbox message changes the focus from the site", () => {
    const body = SRC.slice(
      SRC.indexOf("function drainFocusInbox("),
      SRC.indexOf("function drainFocusInbox(") + 1200,
    );
    expect(body).toMatch(/parseFocusInbox\(localStorage\.getItem\(FOCUS_INBOX_KEY\)\)/);
    expect(body).toMatch(/if \(msg\) writeFocus\(msg\.focus\)/);
  });

  it("is drained beside the purge queue, the other site → userscript hand-off", () => {
    expect(SRC).toMatch(/drainPurgeQueue\(cs\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*drainFocusInbox\(\);/);
  });
});

describe("the filter reaches both pickers", () => {
  it("local: the next-card sites pass the focus", () => {
    // Not [^)]* — that stops inside reviewOrder() and truncates the match.
    const sites = [...BUILT.matchAll(/getDueCards\(2,[^;\n]{0,80}/g)].map((m) => m[0]);
    expect(sites.length).toBeGreaterThan(0);
    for (const s of sites) expect(s).toMatch(/readFocus\(\)/);
  });

  it("local: the stale-card sweep is deliberately NOT filtered", () => {
    // A focus must not stop the sweep pruning cards outside it, or deleted
    // cards would linger whenever a filter happened to be on.
    expect(BUILT).toMatch(/getDueCards\(9999\)/);
  });

  it("cloud: the server gets ?include= so it cannot disagree with the local deck", () => {
    expect(BUILT).toMatch(/include=/);
    expect(BUILT).toMatch(/buildFocusParam/);
  });

  it("matches on title as well as url, since the index carries no title", () => {
    expect(BUILT).toMatch(/focusMatches\(/);
    expect(BUILT).toMatch(/note\?\.title/);
  });
});

describe("setting it", () => {
  it("F opens an inline editor rather than a native prompt", () => {
    // prompt() is blocked outright in some embedded contexts, and the dialog
    // already owns the keyboard here.
    expect(BUILT).toMatch(/KeyF: \(\) => promptForFocus\(\)/);
    expect(BUILT).toMatch(/data-lk-focus-input/);
    expect(BUILT).not.toMatch(/window\.prompt\(/);
  });

  it("the editor's keys do not fall through to the rating handler", () => {
    // Typing "d" in the filter box must not rate the card Again.
    const at = BUILT.indexOf("function promptForFocus(");
    expect(at).toBeGreaterThan(-1);
    expect(BUILT.slice(at, at + 2500)).toMatch(/stopPropagation/);
  });

  it("an empty value clears the focus instead of filtering on nothing", () => {
    expect(BUILT).toMatch(/makeFocus\(input\.value\)/);
  });

  it("the header chip shows the active focus, so it is never invisible state", () => {
    expect(BUILT).toMatch(/activeFocus\.query/);
    expect(BUILT).toMatch(/F to change/);
  });
});
