"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { type Column, Table } from "@/components/ui/Table";
import { Tabs } from "@/components/ui/Tabs";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";

export type ApplicationsTab = "pending" | "approved" | "rejected";

export type ApplicationRowView = {
  id: string;
  business: string;
  town: string;
  plan: "Monthly" | "Lifetime";
  /** "3 Dec 2026". */
  applied: string;
  appliedIso: string;
};

const LABELS: Readonly<Record<ApplicationsTab, string>> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

const EMPTY: Readonly<Record<ApplicationsTab, { title: string; message: string }>> = {
  pending: {
    title: "No applications waiting",
    message: "New shop applications from the Join page show here.",
  },
  approved: { title: "No approved applications yet", message: "Activated shops show here." },
  rejected: { title: "No rejected applications", message: "Rejected applications show here." },
};

/**
 * The admin Applications inbox (P2-09, PRODUCT §15–16): Pending / Approved / Rejected tabs with counts, newest
 * first, keyset pages. The tab and the page cursor live in the URL (`?tab=…&after=…`), so a refresh or a shared
 * link opens the same view. A table from the desktop breakpoint, cards below it; every row opens screen 20.
 */
export function ApplicationsBoard({
  tab,
  counts,
  rows,
  older,
  paged,
}: {
  tab: ApplicationsTab;
  counts: Record<ApplicationsTab, number>;
  rows: ApplicationRowView[];
  /** The next (older) page's cursor, or null on the last page. */
  older: string | null;
  /** True when this isn't the first page. */
  paged: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [shown, setShown] = useState<ApplicationsTab>(tab);
  const [lastTab, setLastTab] = useState<ApplicationsTab>(tab);
  const [switching, startSwitch] = useTransition();
  if (lastTab !== tab) {
    setLastTab(tab);
    setShown(tab);
  }

  const href = (t: ApplicationsTab, after?: string): string => {
    const q = new URLSearchParams();
    if (t !== "pending") q.set("tab", t);
    if (after) q.set("after", after);
    const s = q.toString();
    return s ? `${pathname}?${s}` : pathname;
  };
  const detail = (r: ApplicationRowView): string => `/admin/applications/${r.id}`;

  const columns: ReadonlyArray<Column<ApplicationRowView>> = [
    {
      key: "business",
      header: "Business",
      width: "40%",
      cell: (r) => (
        <Link
          href={detail(r)}
          className="truncate font-semibold underline-offset-2 hover:underline"
          data-testid="application-link"
        >
          {r.business}
        </Link>
      ),
    },
    { key: "town", header: "Town", width: "22%", cell: (r) => r.town },
    { key: "plan", header: "Plan", width: "14%", cell: (r) => r.plan },
    {
      key: "applied",
      header: "Applied",
      width: "24%",
      cell: (r) => <time dateTime={r.appliedIso}>{r.applied}</time>,
    },
  ];

  const empty = <EmptyState title={EMPTY[tab].title} message={EMPTY[tab].message} />;

  return (
    <Tabs
      label="Applications"
      items={(["pending", "approved", "rejected"] as const).map((value) => ({
        value,
        label: LABELS[value],
        count: counts[value],
      }))}
      value={shown}
      onChange={(v) => {
        setShown(v);
        startSwitch(() => {
          router.push(href(v), { scroll: false });
        });
      }}
    >
      <div
        className="duration-quiet flex flex-col gap-3 transition-opacity ease-out"
        style={{ opacity: switching ? 0.6 : 1 }}
        aria-busy={switching}
        data-testid="applications-board"
        data-tab={tab}
      >
        {rows.length === 0 ? (
          <Card data-testid="applications-empty">{empty}</Card>
        ) : desktop ? (
          <Table
            caption={`${LABELS[tab]} applications`}
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            rowAttrs={(r) => ({ "data-testid": "application-row", "data-application-id": r.id })}
            empty={empty}
          />
        ) : (
          // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
          // hydrated, so a press on a card before that waits for the live layout instead of being lost (KI-321).
          <ul
            aria-label={`${LABELS[tab]} applications`}
            className="flex flex-col gap-3"
            inert={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
          >
            {rows.map((r) => (
              <li key={r.id} data-testid="application-row" data-application-id={r.id}>
                <Link
                  href={detail(r)}
                  className="pressable block rounded-[24px]"
                  data-testid="application-link"
                >
                  <Card className="flex items-center gap-3 p-4">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="font-semibold [overflow-wrap:anywhere]">{r.business}</span>
                      <span className="text-small text-ink-2">
                        {r.town} · Applied <time dateTime={r.appliedIso}>{r.applied}</time>
                      </span>
                    </div>
                    <Badge tone={r.plan === "Lifetime" ? "business" : "neutral"}>{r.plan}</Badge>
                    <Icon icon={ChevronRight} className="text-ink-2 shrink-0" />
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {older || paged ? (
          <nav aria-label="Pages" className="flex flex-wrap justify-between gap-2">
            {paged ? (
              <Link href={href(tab)} className="text-small font-semibold underline">
                Back to the newest
              </Link>
            ) : (
              <span />
            )}
            {older ? (
              <Link
                href={href(tab, older)}
                className="text-small font-semibold underline"
                data-testid="applications-older"
              >
                Show older applications
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
    </Tabs>
  );
}
