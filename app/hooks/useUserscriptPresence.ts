"use client";

import { useEffect, useState } from "react";
import { readLivePresence, type LivePresence } from "@/lib/userscript-presence";

// One look per page, shared by every component that asks (/list has two).
// An "absent" answer is not kept: a later mount looks again.
let pending: Promise<Exclude<LivePresence, { state: "checking" }>> | null = null;

function look() {
  if (!pending) {
    pending = readLivePresence();
    void pending.then((p) => {
      if (p.state === "absent") pending = null;
    });
  }
  return pending;
}

/** Whether the userscript (or the extension) is running on this page now. */
export function useUserscriptPresence(): LivePresence {
  const [presence, setPresence] = useState<LivePresence>({ state: "checking" });
  useEffect(() => {
    let live = true;
    void look().then((p) => live && setPresence(p));
    return () => {
      live = false;
    };
  }, []);
  return presence;
}
