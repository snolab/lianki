/** Preserve ordinary text while making untrusted line breaks and terminal controls visible. */
export function terminalText(value: unknown): string {
  return JSON.stringify(String(value))
    .slice(1, -1)
    .replace(
      /[\u007f-\u009f\u2028\u2029]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}
