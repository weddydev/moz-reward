"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { Select } from "@/components/ui/Select";
import { INBOX_FILTER_KEYS, INBOX_FILTERS, type InboxFilters as Filters, inboxHref } from "./inbox";

export function InboxFilters({ filters }: { filters: Filters }): React.JSX.Element {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [shown, show] = useOptimistic(filters);
  return (
    <div
      role="group"
      aria-label="Filter feedback"
      aria-busy={busy}
      className="grid grid-cols-2 gap-3 *:first:col-span-2 sm:grid-cols-3 sm:*:first:col-span-1"
    >
      {INBOX_FILTER_KEYS.map((key) => (
        <Select
          key={key}
          label={INBOX_FILTERS[key].label}
          options={INBOX_FILTERS[key].options}
          value={shown[key]}
          onChange={(e) => {
            const next = { ...shown, [key]: e.target.value };
            start(() => {
              show(next);
              router.push(inboxHref(next), { scroll: false });
            });
          }}
        />
      ))}
    </div>
  );
}
