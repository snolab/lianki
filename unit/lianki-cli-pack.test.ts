// The npm package `lianki` ships only package.json "files" (packages/lianki-cli).
// A module one of them imports but the list leaves out is missing from the
// tarball, and `npx lianki` fails on load (0.7.0: chat-coordination.mjs).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const DIR = join(import.meta.dir, "..", "packages", "lianki-cli");
const pkg = JSON.parse(readFileSync(join(DIR, "package.json"), "utf8")) as {
  files: string[];
  bin: Record<string, string>;
};

/** Every `./x.mjs` a shipped module imports, statically or with import(). */
function localImports(file: string): string[] {
  const src = readFileSync(join(DIR, file), "utf8");
  return [...src.matchAll(/(?:from\s+|import\s*\()\s*["']\.\/([^"']+)["']/g)].map((m) => m[1]!);
}

describe("lianki npm package contents", () => {
  test("every module a shipped module imports is shipped too", () => {
    const shipped = new Set(pkg.files);
    const seen = new Set<string>();
    const queue = [...Object.values(pkg.bin), ...pkg.files.filter((f) => f.endsWith(".mjs"))];
    const missing: string[] = [];
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const dep of localImports(file)) {
        if (!shipped.has(dep)) missing.push(`${file} → ${dep}`);
        queue.push(dep);
      }
    }
    expect(missing).toEqual([]);
  });

  test("the bin is shipped", () => {
    for (const bin of Object.values(pkg.bin)) expect(pkg.files).toContain(bin);
  });
});
