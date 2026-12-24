"use client";

import Link from "next/link";
import { useIntlayer } from "next-intlayer";
import { Icon } from "@/app/components/icons";
import { useUserscriptPresence } from "@/app/hooks/useUserscriptPresence";
import { fill } from "@/lib/roadmap/labels";
import { compareVersions } from "@/lib/troubleshooting";

/** Userscript managers, by name (not translated) and the browsers each runs in. */
const MANAGERS = [
  {
    name: "Tampermonkey",
    href: "https://www.tampermonkey.net/",
    browsers: "Chrome · Edge · Firefox · Safari",
  },
  {
    name: "Violentmonkey",
    href: "https://violentmonkey.github.io/",
    browsers: "Chrome · Edge · Firefox",
  },
  { name: "ScriptCat", href: "https://scriptcat.org/", browsers: "Chrome · Edge" },
] as const;

/** The blog's install guides, by slug (blog/en/<slug>.md). */
const GUIDES = {
  desktop: "2025-02-22-browser-installation-guide",
  ios: "2025-02-23-ios-installation-guide",
  android: "2026-02-25-android-installation-guide",
} as const;

const ver = (v: string) => "v" + v;

export default function UserscriptClient({
  locale,
  latestVersion,
}: {
  locale: string;
  latestVersion: string;
}) {
  const t = useIntlayer("userscript-page");
  const presence = useUserscriptPresence();

  const running = presence.state === "running";
  const version = running && !presence.extension ? presence.version : null;
  const outdated = !!version && compareVersions(latestVersion, version) > 0;

  const [dot, line] =
    presence.state === "checking"
      ? ["bg-gray-400 animate-pulse", t.status.checking]
      : presence.state === "absent"
        ? ["bg-gray-400", t.status.absent]
        : presence.extension
          ? ["bg-green-500", t.status.extension]
          : outdated
            ? ["bg-amber-500", t.status.outdated]
            : ["bg-green-500", t.status.running];

  return (
    <main className="max-w-2xl mx-auto px-4 py-8 space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold flex items-center gap-3">
          <Icon name="puzzlePiece" />
          {t.metadata.title}
        </h1>
        <p className="text-gray-700 dark:text-gray-300">{t.intro}</p>
        <div
          data-userscript-status={
            presence.state === "running" ? (outdated ? "outdated" : "running") : presence.state
          }
          className="flex flex-wrap items-center gap-3 rounded-lg border border-black/10 dark:border-white/10 px-4 py-3"
          aria-live="polite"
        >
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden />
          <span>{line}</span>
          {version && <span className="font-mono text-sm opacity-70">{ver(version)}</span>}
          {(presence.state === "absent" || outdated) && (
            <button
              type="button"
              onClick={() => location.reload()}
              className="ms-auto text-sm underline opacity-80 hover:opacity-100"
            >
              {t.status.recheck}
            </button>
          )}
        </div>
      </header>

      <ol className="space-y-6">
        <Step n={1} title={t.step1.title.value}>
          <p>{t.step1.text}</p>
          <ul className="grid gap-2 sm:grid-cols-3">
            {MANAGERS.map((m) => (
              <li key={m.name}>
                <a
                  href={m.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block h-full rounded-lg border border-black/10 dark:border-white/15 px-3 py-2 hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="block font-semibold">{m.name}</span>
                  <span className="block text-xs opacity-60">{m.browsers}</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="text-sm opacity-70">{t.step1.chrome}</p>
        </Step>

        <Step n={2} title={t.step2.title.value}>
          <p>{t.step2.text}</p>
          <a
            href="/lianki.user.js"
            data-userscript-install
            className={`inline-flex items-center gap-2 rounded-lg px-5 py-3 font-bold ${
              outdated ? "bg-yellow-500 text-white hover:bg-yellow-600" : "lk-btn-primary"
            }`}
          >
            <Icon name="downloadSimple" />
            {outdated ? fill(t.step2.update.value, { version: latestVersion }) : t.step2.button}
          </a>
        </Step>

        <Step n={3} title={t.step3.title.value}>
          <p>{t.step3.text}</p>
        </Step>
      </ol>

      <section className="space-y-2 border-t border-black/10 dark:border-white/10 pt-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide opacity-60">
          {t.guides.title}
        </h2>
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          {(Object.keys(GUIDES) as (keyof typeof GUIDES)[]).map((k) => (
            <li key={k}>
              <Link href={`/${locale}/blog/${GUIDES[k]}`} className="underline">
                {t.guides[k]}
              </Link>
            </li>
          ))}
          <li>
            <Link href="/troubleshooting" className="underline">
              {t.guides.trouble}
            </Link>
          </li>
        </ul>
      </section>
    </main>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/5 dark:bg-white/10 font-bold"
        aria-hidden
      >
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <h2 className="text-xl font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  );
}
