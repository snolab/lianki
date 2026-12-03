import { expect, test } from "bun:test";
import { terminalText } from "../scripts/dev/terminal-text";

test("terminal text preserves ordinary values and renders untrusted line/control characters visibly", () => {
  expect(terminalText("ordinary text %s")).toBe("ordinary text %s");
  expect(terminalText(42)).toBe("42");
  expect(terminalText("first\r\n[forged] next\u001b[31m")).toBe(
    "first\\r\\n[forged] next\\u001b[31m",
  );
  expect(terminalText("a\u0085b\u2028c\u2029d\u007f")).toBe("a\\u0085b\\u2028c\\u2029d\\u007f");
  expect(terminalText('"quoted" \\ path')).toBe('\\"quoted\\" \\\\ path');
});
