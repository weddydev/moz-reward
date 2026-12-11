"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Tabs } from "@/components/ui/Tabs";
import { MODERATION_PATH, QUEUE_TAB_LABELS, QUEUE_TABS, type QueueTab } from "./view";

/**
 * The moderation page's tabs (P4-04 plan §4.2): Queue, Appeals and P3-06's Live offers. The tab lives in the URL
 * (`?tab=…`), so a refresh or the Overview's alert link opens the same view; the panel is the server's.
 */
export function ModerationTabs({
  tab,
  counts,
  children,
}: {
  tab: QueueTab;
  counts: { queue: number; appeals: number };
  children: React.ReactNode;
}): React.JSX.Element {
  const router = useRouter();
  const [shown, setShown] = useState<QueueTab>(tab);
  const [lastTab, setLastTab] = useState<QueueTab>(tab);
  const [switching, startSwitch] = useTransition();
  if (lastTab !== tab) {
    setLastTab(tab);
    setShown(tab);
  }
  return (
    <Tabs
      label="Moderation"
      items={QUEUE_TABS.map((value) => ({
        value,
        label: QUEUE_TAB_LABELS[value],
        ...(value === "offers" ? {} : { count: counts[value] }),
      }))}
      value={shown}
      onChange={(v) => {
        setShown(v);
        startSwitch(() => {
          router.push(v === "queue" ? MODERATION_PATH : `${MODERATION_PATH}?tab=${v}`, {
            scroll: false,
          });
        });
      }}
    >
      <div
        className="duration-quiet flex flex-col gap-4 transition-opacity ease-out"
        style={{ opacity: switching ? 0.6 : 1 }}
        aria-busy={switching}
        data-testid="moderation-board"
        data-tab={tab}
      >
        {children}
      </div>
    </Tabs>
  );
}
