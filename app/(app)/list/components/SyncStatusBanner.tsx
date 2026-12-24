"use client";

import { useState, useEffect } from "react";
import { Icon, type IconName } from "@/app/components/icons";
import { longDateTime } from "@/lib/dates";
import { useIntlayer } from "next-intlayer";
import { fill } from "@/lib/roadmap/labels";
import { useUserscriptPresence } from "@/app/hooks/useUserscriptPresence";

type Props = {
  /** MongoDB card count. Pass null/undefined for guest (no cloud storage). */
  mongoCount?: number | null;
};

type UserscriptStatus = {
  version: string;
  cardCount: number;
  dueCount: number;
  lastSync: number;
};

function Box({ icon, label, count }: { icon: IconName; label: string; count: number | null }) {
  return (
    <div className="flex flex-col items-center border border-gray-200 dark:border-gray-700 rounded-md px-3 py-2 min-w-[64px] text-center">
      <Icon name={icon} className="text-lg mb-0.5" />
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      <span className="font-mono font-bold text-sm">{count === null ? "…" : count}</span>
    </div>
  );
}

function UserscriptBox({
  label,
  version,
  status,
}: {
  label: string;
  version: string | null;
  status: UserscriptStatus | null;
}) {
  const s = useIntlayer("list-ui").sync;
  return (
    <div
      className="flex flex-col items-center border border-blue-300 dark:border-blue-700 rounded-md px-3 py-2 min-w-[64px] text-center"
      title={status ? fill(s.lastSync.value, { time: longDateTime(status.lastSync) }) : undefined}
    >
      <Icon name="puzzlePiece" className="text-lg mb-0.5" />
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      {version && <span className="font-mono font-bold text-sm">v{version}</span>}
      {status && (
        <span className="text-xs text-gray-400">
          {fill(s.cards.value, { n: status.cardCount })}
        </span>
      )}
    </div>
  );
}

/**
 * Where this account's cards are: the userscript and its own storage, this
 * browser's copy, the cloud. The userscript's boxes show only while it runs on
 * this page (useUserscriptPresence); `lk:status` alone is what an earlier run
 * left, and showed a userscript to people who never installed one.
 */
export function SyncStatusBanner({ mongoCount }: Props) {
  const s = useIntlayer("list-ui").sync;
  const presence = useUserscriptPresence();
  const running = presence.state === "running";
  const [gmCount, setGmCount] = useState<number | null>(null);
  const [idbCount, setIdbCount] = useState<number | null>(null);
  const [userscript, setUserscript] = useState<UserscriptStatus | null>(null);
  const isGuest = mongoCount == null;

  useEffect(() => {
    if (!running) return;
    try {
      const raw = localStorage.getItem("lk:status");
      if (raw) setUserscript(JSON.parse(raw));
    } catch {}
  }, [running]);

  useEffect(() => {
    (async () => {
      try {
        const { openDB } = await import("idb");
        const db = await openDB("lianki-keyval", 1, {
          upgrade(db) {
            if (!db.objectStoreNames.contains("keyval")) db.createObjectStore("keyval");
          },
        });
        const tx = db.transaction("keyval", "readonly");
        const store = tx.objectStore("keyval");
        const [allKeys, gm] = await Promise.all([store.getAllKeys(), store.get("meta:gm-count")]);
        await tx.done;
        db.close();
        setIdbCount(
          allKeys.filter((k) => typeof k === "string" && (k as string).startsWith("card:")).length,
        );
        setGmCount(typeof gm === "number" ? gm : null);
      } catch {
        setIdbCount(0);
      }
    })();
  }, []);

  // No userscript and nothing kept in this browser: the cloud count alone
  // repeats "Total cards" above, so there is nothing to show.
  const showLocal = running || (idbCount ?? 0) > 0;
  if (!showLocal) return null;

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {presence.state === "running" && (
        <>
          <UserscriptBox
            label={presence.extension ? s.extension.value : s.userscript.value}
            // The extension's GM_info is the shim's, not its release: no version.
            version={presence.extension ? null : (presence.version ?? userscript?.version ?? null)}
            status={userscript}
          />
          <span className="text-gray-400 text-lg">→</span>
          <Box icon="floppyDisk" label={s.script.value} count={gmCount} />
          <span className="text-gray-400 text-lg">→</span>
        </>
      )}
      <Box icon="folderSimple" label={s.local.value} count={idbCount} />
      {!isGuest && (
        <>
          <span className="text-gray-400 text-lg">→</span>
          <Box icon="cloud" label={s.cloud.value} count={mongoCount} />
        </>
      )}
    </div>
  );
}
