import { expect, it } from "bun:test";

it("full chat yields Escape to Gantt details before leaving its own fullscreen mode", () => {
  const result = Bun.spawnSync(["bun", "test", "./gantt-escape-mount.tsx"], {
    cwd: `${import.meta.dir}/support`,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  if (result.exitCode !== 0) console.error(output);
  expect(result.exitCode).toBe(0);
  expect(output).toMatch(/\b6 pass\b/);
  expect(output).toMatch(/\b0 fail\b/);
}, 90_000);
