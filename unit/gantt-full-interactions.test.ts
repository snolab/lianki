import { expect, it } from "bun:test";

it("mounted Gantt state details, pinch lock and post-disclosure anchors", () => {
  const result = Bun.spawnSync(["bun", "test", "./gantt-full-interactions-mount.tsx"], {
    cwd: `${import.meta.dir}/support`,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  if (result.exitCode !== 0) console.error(output);
  expect(result.exitCode).toBe(0);
  expect(output).toMatch(/\b7 pass\b/);
  expect(output).toMatch(/\b0 fail\b/);
}, 60_000);
