#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

// Supply a locally installed, trusted tla2tools.jar; never download executables
// implicitly or read application credentials for a formal model check.
// Official release: https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4
// CI pins the jar checksum in .github/workflows/formal-models.yml.
const jar = process.argv[2];
if (!jar || !(await Bun.file(jar).exists())) {
  console.error("Usage: bun scripts/qa/tlc.mjs /path/to/tla2tools.jar (requires Java 17+)");
  process.exit(2);
}
const root = resolve(import.meta.dir, "../..");
const stateDir = await mkdtemp(join(tmpdir(), "lianki-tlc-"));
try {
  const child = Bun.spawn(
    [
      "java",
      "-Xmx1g",
      "-XX:+UseParallelGC",
      "-cp",
      resolve(jar),
      "tlc2.TLC",
      "-workers",
      "1",
      "-metadir",
      stateDir,
      "-config",
      "formal/sync/SyncMerge.cfg",
      "formal/sync/SyncMerge.tla",
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = await child.exited;
} finally {
  await rm(stateDir, { recursive: true, force: true });
}
