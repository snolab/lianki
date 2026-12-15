import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { USERSCRIPT_VERSION_ATTRIBUTE, publishUserscriptVersion } from "../lib/userscript-install";

test("publishes only the version on trusted application origins and never clears a newer marker", async () => {
  const win = new Window();
  const el = win.document.documentElement as unknown as Element;
  try {
    for (const origin of [
      "https://example.com",
      "https://lianki.com.evil.test",
      "http://lianki.com",
      "https://other.lianki.com",
      "http://localhost:3000",
    ]) {
      publishUserscriptVersion(el, origin, "2.10.0")();
      expect(el.hasAttribute(USERSCRIPT_VERSION_ATTRIBUTE)).toBe(false);
    }
    for (const bad of ["bad", undefined, null, "2.10", "2.10.0-beta"]) {
      publishUserscriptVersion(el, "https://lianki.com", bad)();
      expect(el.hasAttribute(USERSCRIPT_VERSION_ATTRIBUTE)).toBe(false);
    }
    for (const origin of [
      "https://lianki.com",
      "https://www.lianki.com",
      "https://preview.lianki.com",
    ]) {
      const stop = publishUserscriptVersion(el, origin, "2.10.0");
      expect(el.getAttribute(USERSCRIPT_VERSION_ATTRIBUTE)).toBe("2.10.0");
      stop();
      expect(el.hasAttribute(USERSCRIPT_VERSION_ATTRIBUTE)).toBe(false);
    }
    const stop = publishUserscriptVersion(el, "https://lianki.com", "2.10.0");
    el.setAttribute(USERSCRIPT_VERSION_ATTRIBUTE, "2.11.0");
    stop();
    expect(el.getAttribute(USERSCRIPT_VERSION_ATTRIBUTE)).toBe("2.11.0");
  } finally {
    await win.happyDOM.close();
  }
});
