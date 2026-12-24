/**
 * Is the Lianki userscript running in this browser right now?
 *
 * Read the live markers on <html> (lib/userscript-install.ts), never
 * `localStorage["lk:status"]`: that is what an earlier run wrote, and it stays
 * after the script is removed or disabled, so /list showed a "Userscript v…"
 * box to someone who had no userscript at all (owner, 2026-12-24).
 */
import { detectPresence, type Presence } from "./troubleshooting";
import { EXTENSION_ATTRIBUTE } from "./userscript-install";

/** What a page shows about the userscript. */
export type LivePresence =
  | { state: "checking" }
  | { state: "absent" }
  | {
      state: "running";
      /** The running script's own version; null when it does not publish one. */
      version: string | null;
      /** The Chrome extension, not a userscript manager: its version is not the release's. */
      extension: boolean;
    };

/**
 * The userscript mounts at document-end, after the page's own scripts may have
 * looked, so one immediate look races it and reports "not running" on a
 * healthy install: look again until it shows, up to `timeoutMs`.
 */
export async function waitForPresence(
  doc: Document = document,
  timeoutMs = 3000,
): Promise<Presence> {
  for (let waited = 0; ; waited += 250) {
    const p = detectPresence(doc);
    if (p.running || waited >= timeoutMs) return p;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** The page-facing reading: running (userscript or extension) or absent. */
export async function readLivePresence(
  doc: Document = document,
  timeoutMs = 3000,
): Promise<Exclude<LivePresence, { state: "checking" }>> {
  const extension = () => doc.documentElement.hasAttribute(EXTENSION_ATTRIBUTE);
  // The extension marks <html> before its async storage read; the script it
  // runs publishes its version later. Either is enough to say "running".
  if (extension()) return { state: "running", version: null, extension: true };
  const p = await waitForPresence(doc, timeoutMs);
  if (extension()) return { state: "running", version: null, extension: true };
  return p.running
    ? { state: "running", version: p.version, extension: false }
    : { state: "absent" };
}
