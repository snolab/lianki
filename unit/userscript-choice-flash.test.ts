import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "bun:test";

/**
 * Visual feedback for the rating you picked.
 *
 * Rating by keyboard gave none: the keypress submitted the review and the four
 * buttons stayed identical, so there was no way to tell which rating landed or
 * whether the key had registered at all.
 *
 * Runs against the BUILT public/lianki.user.js, since that is what users
 * install.
 */
const BUILT = readFileSync(join(process.cwd(), "public/lianki.user.js"), "utf-8");

function sliceDecl(decl: string) {
  const start = BUILT.indexOf(decl);
  if (start === -1) throw new Error(`${decl} not found in the built userscript`);
  const open = BUILT.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < BUILT.length; i++) {
    if (BUILT[i] === "{") depth++;
    else if (BUILT[i] === "}" && --depth === 0) return BUILT.slice(start, i + 1);
  }
  throw new Error("unterminated block");
}

describe("every input path flashes", () => {
  it("routes all four ratings through the wrapper, not doReview directly", () => {
    // doReview cannot carry the flash: it is reassigned to doReviewOffline
    // once offline storage is ready, so a flash inside either copy misses the
    // other path.
    for (const r of [1, 2, 3, 4]) {
      expect(BUILT).toMatch(new RegExp(`rate\\(${r}\\)`));
    }
    const keys = sliceDecl("const KEYS = ");
    expect(keys).not.toMatch(/doReview\(/);
  });

  it("covers keyboard, the frame relay and clicks from one place", () => {
    // The relay calls keyAction → KEYS, so wrapping KEYS covers keys that
    // never reach this document.
    const rate = sliceDecl("function rate(");
    expect(rate).toMatch(/flashChoice/);
    expect(rate).toMatch(/doReview\(rating\)/);
    expect(BUILT).toMatch(/rate\(Number\(o\.rating\)\)/);
  });

  it("flashes delete and restore too, not only the ratings", () => {
    expect(BUILT).toMatch(/chooseDelete\(\)/);
    expect(BUILT).toMatch(/flashChoice\("delete"\)/);
    expect(BUILT).toMatch(/flashChoice\("restore"\)/);
  });
});

describe("the flash itself", () => {
  const fn = sliceDecl("function flashChoice(");

  it("finds the button by the attribute the buttons carry", () => {
    expect(BUILT).toMatch(/data-lk-choice/);
    expect(fn).toMatch(/querySelector/);
  });

  it("holds a selected look instead of reverting", () => {
    // The dialog is waiting on the server at that point, and "which one did I
    // press?" is exactly the question to answer while it waits.
    expect(fn).toMatch(/aria-pressed/);
    expect(fn).toMatch(/brightness\(1\.15\)/);
  });

  it("does not touch a button the dialog has already replaced", () => {
    // Reviewing advances to the next card; the deferred step must not write
    // styles onto a detached node.
    expect(fn).toMatch(/isConnected/);
  });

  it("no-ops when there is no dialog, rather than throwing", () => {
    expect(fn).toMatch(/if \(!dialog\)\s*\n?\s*return/);
  });
});
