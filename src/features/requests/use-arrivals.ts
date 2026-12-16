"use client";

import { useEffect, useRef, useState } from "react";
import { play } from "@/lib/sound";
import { type ArrivalRow, freshArrivals } from "./arrivals";

/**
 * Request ids that arrived while the page was open (DESIGN §8.7; the Requests board and the Overview queue), by
 * `freshArrivals`: never on the first render, a tab switch or an older page, and never a row that only moved into
 * view because another left, so only live arrivals slide in (with the soft `tick` when the dashboard tab has focus
 * and sounds are on) and are announced. `rows` is the whole loaded list; `shown` limits arrivals to the rows drawn.
 */
export function useArrivals(
  rows: readonly ArrivalRow[],
  key: string,
  live: boolean,
  shown?: number,
): ReadonlySet<string> {
  const seen = useRef<{ key: string; rows: readonly ArrivalRow[] } | null>(null);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const before = seen.current;
    seen.current = { key, rows };
    if (!before || before.key !== key || !live) {
      setArrived(new Set());
      return;
    }
    const fresh = freshArrivals(before.rows, rows, shown);
    // Earlier arrivals still on the list keep their mark, so a second arrival doesn't cut the first one's 1.2 s
    // glow short (P2-A close code review); a row that left drops out. Only a new key (tab) or going quiet clears.
    const present = new Set(rows.map((r) => r.id));
    setArrived((prev) => {
      const kept = [...prev].filter((id) => present.has(id));
      if (fresh.length === 0 && kept.length === prev.size) return prev;
      return new Set([...kept, ...fresh]);
    });
    if (fresh.length > 0 && document.hasFocus()) play("tick");
    // One below the rows drawn is news too to someone who can't see the count change.
    const news = freshArrivals(before.rows, rows).length;
    if (news > 0)
      document.dispatchEvent(
        new CustomEvent("say", {
          detail: news === 1 ? "New request." : `${String(news)} new requests.`,
        }),
      );
  }, [rows, key, live, shown]);
  return arrived;
}
