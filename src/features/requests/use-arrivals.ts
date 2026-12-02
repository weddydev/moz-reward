"use client";

import { useEffect, useRef, useState } from "react";
import { play } from "@/lib/sound";

/**
 * Request ids that arrived while the page was open (DESIGN §8.7; the Requests board and the Overview queue): a row that wasn't on the first page of this
 * tab before a realtime refresh. Never on the first render, a tab switch or an older page, so only live
 * arrivals slide in (with the soft `tick` when the dashboard tab has focus and sounds are on).
 */
export function useArrivals(
  rows: readonly { id: string }[],
  key: string,
  live: boolean,
): ReadonlySet<string> {
  const seen = useRef<{ key: string; ids: Set<string> } | null>(null);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ids = new Set(rows.map((r) => r.id));
    const before = seen.current;
    seen.current = { key, ids };
    if (!before || before.key !== key || !live) {
      setArrived(new Set());
      return;
    }
    const fresh = rows.filter((r) => !before.ids.has(r.id)).map((r) => r.id);
    setArrived(new Set(fresh));
    if (fresh.length > 0 && document.hasFocus()) play("tick");
  }, [rows, key, live]);
  return arrived;
}
