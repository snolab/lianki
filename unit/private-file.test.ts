import { expect, test } from "bun:test";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePrivateFile } from "../scripts/dev/private-file";

test("private writes replace a destination symlink without changing its target", () => {
  const dir = mkdtempSync(join(tmpdir(), "private-write-"));
  const target = join(dir, "target"),
    output = join(dir, "output");
  writeFileSync(target, "untouched");
  symlinkSync(target, output);
  writePrivateFile(output, "synthetic fixture");
  expect(readFileSync(target, "utf8")).toBe("untouched");
  const fd = openSync(output, "r");
  try {
    expect(readFileSync(fd, "utf8")).toBe("synthetic fixture");
    expect(fstatSync(fd).mode & 0o777).toBe(0o600);
  } finally {
    closeSync(fd);
  }
  writePrivateFile(output, new Uint8Array([65, 66]));
  const next = openSync(output, "r");
  try {
    expect(fstatSync(next).mode & 0o777).toBe(0o600);
    expect(readFileSync(next, "utf8")).toBe("AB");
  } finally {
    closeSync(next);
  }
  expect(readdirSync(dir).sort()).toEqual(["output", "target"]);
});

test("failed publication leaves the prior destination intact and removes the temporary file", () => {
  const dir = mkdtempSync(join(tmpdir(), "private-fail-"));
  const output = join(dir, "directory");
  mkdirSync(output);
  expect(() => writePrivateFile(output, "fixture")).toThrow();
  expect(statSync(output).isDirectory()).toBe(true);
  expect(readdirSync(dir)).toEqual(["directory"]);
  expect(() => writePrivateFile(join(dir, "bad"), {} as string)).toThrow();
  expect(readdirSync(dir)).toEqual(["directory"]);
});
