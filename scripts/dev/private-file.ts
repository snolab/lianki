import { closeSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Publish a complete private file without following a destination symlink or exposing partial bytes. */
export function writePrivateFile(path: string, body: string | Uint8Array): void {
  const temporary = join(dirname(path), `.lianki-private-${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, body);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, path);
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}
