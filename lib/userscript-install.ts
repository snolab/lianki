/** Live, non-secret presence hint. Never use this marker as an authorization gate. */
export const USERSCRIPT_VERSION_ATTRIBUTE = "data-lianki-userscript-version";
/** On the userscript's floating card control (any site), whatever its icon (🔖, 📗, a rating). */
export const USERSCRIPT_CONTROL_ATTRIBUTE = "data-lianki-control";
/**
 * Set on <html> by the Chrome extension (packages/ext/src/content.ts,
 * `dataset.liankiExt`), which runs the same userscript code. Its GM_info
 * version is the shim's, not the release's, so it is never compared.
 */
export const EXTENSION_ATTRIBUTE = "data-lianki-ext";

const versionParts = (value: unknown): number[] | null =>
  typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)
    ? value.split(".").map(Number)
    : null;

/** A DOM attribute crosses userscript isolated worlds; other websites receive no version marker. */
export function publishUserscriptVersion(
  root: Element,
  origin: string,
  version: unknown,
): () => void {
  if (
    !["https://lianki.com", "https://www.lianki.com", "https://preview.lianki.com"].includes(
      origin,
    ) ||
    !versionParts(version)
  )
    return () => {};
  const value = version as string;
  root.setAttribute(USERSCRIPT_VERSION_ATTRIBUTE, value);
  return () => {
    if (root.getAttribute(USERSCRIPT_VERSION_ATTRIBUTE) === value)
      root.removeAttribute(USERSCRIPT_VERSION_ATTRIBUTE);
  };
}
