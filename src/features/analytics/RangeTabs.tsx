"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { Tabs } from "@/components/ui/Tabs";
import { ANALYTICS_RANGES, type AnalyticsRange } from "@/lib/dashboard/analytics";

const ITEMS = ANALYTICS_RANGES.map((r) => ({ value: String(r), label: `${String(r)} days` }));

/**
 * The Analytics date range (P2-07): 7 / 30 / 90 days as the Molten tabs, the choice in the URL (`?range=`), so the
 * server renders the period and a reload or a shared link keeps it. The pill moves at once; the panel dims while
 * the new period loads (as the Requests tabs).
 */
export function RangeTabs({
  range,
  children,
}: {
  range: AnalyticsRange;
  children: ReactNode;
}): React.JSX.Element {
  const router = useRouter();
  const [switching, startSwitch] = useTransition();
  const [shown, setShown] = useState(String(range));
  const [last, setLast] = useState(range);
  if (last !== range) {
    setLast(range);
    setShown(String(range));
  }
  return (
    <Tabs
      label="Date range"
      items={ITEMS}
      value={shown}
      onChange={(v) => {
        setShown(v);
        startSwitch(() => {
          router.push(`/dashboard/analytics?range=${v}`, { scroll: false });
        });
      }}
    >
      <div
        className="duration-quiet flex flex-col gap-5 transition-opacity ease-out"
        style={{ opacity: switching ? 0.6 : 1 }}
        aria-busy={switching}
        data-testid="analytics-board"
        data-range={range}
      >
        {children}
      </div>
    </Tabs>
  );
}
