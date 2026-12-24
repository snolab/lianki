import { describe, expect, it } from "bun:test";
import { readLivePresence } from "@/lib/userscript-presence";
import { EXTENSION_ATTRIBUTE, USERSCRIPT_VERSION_ATTRIBUTE } from "@/lib/userscript-install";

/** A stand-in Document: the <html> attributes and the control lookups presence reads. */
function fakeDoc(attrs: Record<string, string> = {}, later: Record<string, string> = {}): Document {
  let reads = 0;
  const current = () => (reads > 1 ? { ...attrs, ...later } : attrs);
  return {
    documentElement: {
      getAttribute: (n: string) => {
        reads++;
        return current()[n] ?? null;
      },
      hasAttribute: (n: string) => n in current(),
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as Document;
}

describe("readLivePresence", () => {
  it("reads absent with no marker, whatever an earlier run left in localStorage", async () => {
    // lk:status is never consulted: it outlives an uninstalled script.
    expect(await readLivePresence(fakeDoc(), 0)).toEqual({ state: "absent" });
  });

  it("reads the running userscript and its version from <html>", async () => {
    const doc = fakeDoc({ [USERSCRIPT_VERSION_ATTRIBUTE]: "2.24.40" });
    expect(await readLivePresence(doc, 0)).toEqual({
      state: "running",
      version: "2.24.40",
      extension: false,
    });
  });

  it("waits for a userscript that mounts after the page looked", async () => {
    const doc = fakeDoc({}, { [USERSCRIPT_VERSION_ATTRIBUTE]: "2.24.40" });
    expect(await readLivePresence(doc, 1000)).toEqual({
      state: "running",
      version: "2.24.40",
      extension: false,
    });
  });

  it("names the extension and drops its shim version", async () => {
    const doc = fakeDoc({
      [EXTENSION_ATTRIBUTE]: "loaded",
      [USERSCRIPT_VERSION_ATTRIBUTE]: "2.23.17",
    });
    expect(await readLivePresence(doc, 0)).toEqual({
      state: "running",
      version: null,
      extension: true,
    });
  });
});
