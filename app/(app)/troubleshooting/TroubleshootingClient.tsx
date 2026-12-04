"use client";

import { useCallback, useEffect, useState } from "react";
import { useIntlayer } from "next-intlayer";
import { readLocalStore, readUserscriptStatus } from "@/app/lib/localStore";
import { LIANKI_USERSCRIPT_VERSION } from "@/lib/userscript-version";
import {
  buildChecks,
  formatReport,
  verdict,
  type Check,
  type CheckState,
  type Readings,
} from "@/lib/troubleshooting";

/**
 * Detect the userscript by its floating button.
 *
 * The script runs in an isolated world, so none of its globals are reachable
 * from the page — but it appends the button to `document.body`, and the DOM is
 * shared. This is the only reliable in-page signal that it is running here.
 */
const BOOKMARK = "\u{1F516}";
function buttonPresent(): boolean {
  return [...document.querySelectorAll("button")].some((b) =>
    (b.textContent ?? "").includes(BOOKMARK),
  );
}

const DOT: Record<CheckState, string> = {
  ok: "bg-green-500",
  warn: "bg-amber-500",
  bad: "bg-red-500",
  unknown: "bg-gray-400",
};

export default function TroubleshootingClient({ isLoggedIn }: { isLoggedIn: boolean }) {
  const [readings, setReadings] = useState<Readings | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [copied, setCopied] = useState(false);
  const tr = useIntlayer("troubleshooting-page");

  const run = useCallback(async () => {
    setCopied(false);
    // The userscript mounts at document-idle, so an immediate check races it
    // and reports "not running" on a perfectly healthy install.
    await new Promise((r) => setTimeout(r, 1500));

    let localCards: number | null = null;
    try {
      localCards = (await readLocalStore()).cards.length;
    } catch {
      // IndexedDB is unavailable in private windows and with site data blocked;
      // "could not read" is a different answer from "zero cards".
    }

    let cloudCards: number | null = null;
    if (isLoggedIn) {
      try {
        const res = await fetch("/api/fsrs/stats");
        if (res.ok) {
          // storeStats answers { backend, notes, due, goals } — not `total`.
          const data = (await res.json()) as { notes?: number };
          cloudCards = typeof data.notes === "number" ? data.notes : null;
        }
      } catch {
        // Offline, or the request was blocked — reported as a warning row.
      }
    }

    const next: Readings = {
      buttonPresent: buttonPresent(),
      status: readUserscriptStatus(),
      expectedVersion: LIANKI_USERSCRIPT_VERSION,
      localCards,
      signedIn: isLoggedIn,
      cloudCards,
    };
    setReadings(next);
    setChecks(buildChecks(next));
  }, [isLoggedIn]);

  useEffect(() => {
    void run();
  }, [run]);

  async function copyReport() {
    if (!readings) return;
    const text = formatReport(readings, checks, navigator.userAgent);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard is refused in some contexts; select the pre instead.
      const pre = document.getElementById("lk-report");
      if (pre) {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(pre);
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
  }

  const v = readings ? verdict(readings) : null;

  return (
    <div>
      <div className="flex items-center gap-3 mb-6">
        <button
          type="button"
          onClick={() => void run()}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800"
        >
          {tr.runAgain.value}
        </button>
        {readings && (
          <button
            type="button"
            onClick={() => void copyReport()}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            {copied ? tr.copied.value : tr.copyReport.value}
          </button>
        )}
      </div>

      {!readings && <p className="text-sm text-gray-500 dark:text-gray-400">{tr.running.value}</p>}

      {v && (
        <div
          className={`mb-6 rounded-lg p-4 text-sm font-medium ${
            v.state === "ok"
              ? "bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100"
              : v.state === "bad"
                ? "bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100"
                : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"
          }`}
        >
          {v.summary}
        </div>
      )}

      <dl className="divide-y divide-gray-200 dark:divide-gray-700">
        {checks.map((c) => (
          <div key={c.id} className="py-3">
            <div className="flex items-baseline gap-3">
              <span
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[c.state]}`}
                aria-hidden
              />
              <dt className="flex-1 text-sm text-gray-700 dark:text-gray-300">{c.label}</dt>
              <dd className="text-sm font-semibold tabular-nums">{c.value}</dd>
            </div>
            {c.hint && (
              <p className="ml-5 mt-1 text-xs text-gray-500 dark:text-gray-400">{c.hint}</p>
            )}
          </div>
        ))}
      </dl>

      {readings && (
        <details className="mt-8">
          <summary className="cursor-pointer text-sm text-gray-600 dark:text-gray-400">
            {tr.reportSummary.value}
          </summary>
          <pre
            id="lk-report"
            className="mt-3 overflow-x-auto rounded-md bg-gray-100 p-3 text-xs dark:bg-gray-800"
          >
            {formatReport(
              readings,
              checks,
              typeof navigator === "undefined" ? "" : navigator.userAgent,
            )}
          </pre>
        </details>
      )}
    </div>
  );
}
