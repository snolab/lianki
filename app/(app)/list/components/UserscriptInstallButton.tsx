"use client";

import Link from "next/link";
import { useIntlayer } from "next-intlayer";
import { fill } from "@/lib/roadmap/labels";
import { compareVersions } from "@/lib/troubleshooting";
import { useUserscriptPresence } from "@/app/hooks/useUserscriptPresence";

type Props = {
  latestVersion: string;
};

/**
 * /list's userscript button, from what is running on this page now (not the
 * `lk:status` an earlier run left behind): Install when nothing runs, which
 * opens /userscript (a manager first, then the script; the bare .user.js is a
 * wall of code without one), Update when an older one runs, nothing otherwise.
 */
export default function UserscriptInstallButton({ latestVersion }: Props) {
  const t = useIntlayer("list-ui").install;
  const presence = useUserscriptPresence();

  if (presence.state === "checking") return null;
  // The extension updates itself from its store; its version is the shim's.
  if (presence.state === "running" && presence.extension) return null;
  const installedVersion = presence.state === "running" ? presence.version : null;
  const outdated = !!installedVersion && compareVersions(latestVersion, installedVersion) > 0;
  if (presence.state === "running" && !outdated) return null;

  if (outdated) {
    return (
      <a
        href="/lianki.user.js"
        className="bg-yellow-500 text-white font-bold py-3 px-6 rounded-lg hover:bg-yellow-600 flex items-center gap-2"
        title={fill(t.updateTitle.value, {
          installed: installedVersion ?? "?",
          latest: latestVersion,
        })}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-5 w-5"
          viewBox="0 0 20 20"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
            clipRule="evenodd"
          />
        </svg>
        {fill(t.update.value, { version: latestVersion })}
      </a>
    );
  }

  return (
    <Link
      href="/userscript"
      className="bg-primary text-on-primary font-bold py-3 px-6 rounded-lg hover:bg-blue-700 flex items-center gap-2"
      title={t.installTitle.value}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-5 w-5"
        viewBox="0 0 20 20"
        fill="currentColor"
      >
        <path
          fillRule="evenodd"
          d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z"
          clipRule="evenodd"
        />
      </svg>
      {t.install}
    </Link>
  );
}
