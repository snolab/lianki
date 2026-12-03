import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { validStunUrls } from "../lib/stun-urls";
import { parseConfigValue } from "../lib/config";

test("STUN lists preserve existing schemes, separators, ports and empty-list behavior", () => {
  for (const value of [
    "",
    "stun:a",
    "stuns:a:00001",
    " \tstun:a\n",
    "stun:a,",
    "stun:a,stuns:b:3478",
    "stun:a stun:b",
    "stun:astun:b",
    "stun:a\tstuns:b",
  ])
    expect(validStunUrls(value)).toBe(true);
  for (const value of [
    " ",
    "stun:",
    "STUN:a",
    "turn:a",
    "stun:a:",
    "stun:a:123456",
    "stun:a,,stun:b",
    "stun:a, ",
    "stun:a!",
    "stun:[::1]",
  ])
    expect(validStunUrls(value)).toBe(false);
  expect(parseConfigValue("stt.worker.stunUrls", "stuns:a:3478,stun:b").ok).toBe(true);
  expect(parseConfigValue("stt.worker.stunUrls", "stun:a!").ok).toBe(false);
});

test("malformed repeated STUN prefixes finish within a bounded child process", () => {
  expect(() =>
    execFileSync(
      process.execPath,
      [
        "-e",
        'import { validStunUrls } from "./lib/stun-urls"; if (validStunUrls("stun:-" + "\\tstun:-".repeat(60) + "!")) process.exit(1);',
      ],
      { cwd: process.cwd(), timeout: 3000 },
    ),
  ).not.toThrow();
});
