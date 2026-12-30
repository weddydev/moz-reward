"use client";

import { RotateCw } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { type Column, Table } from "@/components/ui/Table";
import { toast } from "@/components/ui/Toast";
import { type PlanType } from "@/lib/billing";
import type { PlanPrices } from "@/lib/plan-prices";
import { PLANS } from "@/lib/registration-fields";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { RenewalDialog } from "./RenewalDialog";
import type { PlanRowView } from "./rows";

type Filter = "all" | PlanType;
/**
 * Plans & payments (P2-09, PRODUCT §15–16): every shop's plan, soonest expiry first (lifetime last), filtered by
 * plan type in the URL (`?type=`), with its standing; admin owner and finance record a renewal payment for a monthly
 * plan (1–12 months; the new expiry counts from the later of today and the old one). Then the latest invoices,
 * each downloadable as a PDF (the admin route). A table from the desktop breakpoint, cards below it.
 */
export function PlansBoard({
  filter,
  plans,
  page,
  hasMore,
  today,
  prices,
}: {
  filter: Filter;
  plans: PlanRowView[];
  page: number;
  hasMore: boolean;
  today: string;
  /** What a renewal outside the UK starts from (IC-5). */
  prices: PlanPrices;
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [shown, setShown] = useState<Filter>(filter);
  const [lastFilter, setLastFilter] = useState<Filter>(filter);
  const [switching, startSwitch] = useTransition();
  const [renewing, setRenewing] = useState<PlanRowView | null>(null);
  if (lastFilter !== filter) {
    setLastFilter(filter);
    setShown(filter);
  }

  const href = (f: Filter, p = 0): string => {
    const q = new URLSearchParams();
    if (f !== "all") q.set("type", f);
    if (p > 0) q.set("page", String(p));
    const s = q.toString();
    return s ? `${pathname}?${s}` : pathname;
  };

  const renew = (r: PlanRowView) =>
    r.renewable ? (
      <Button
        size={46}
        variant="ghost"
        icon={<Icon icon={RotateCw} size={16} />}
        onClick={() => {
          setRenewing(r);
        }}
        aria-label={`Record a renewal for ${r.shop}`}
        data-testid="plan-renew"
      >
        Renew
      </Button>
    ) : null;

  const columns: ReadonlyArray<Column<PlanRowView>> = [
    {
      key: "shop",
      header: "Shop",
      width: "30%",
      cell: (r) => (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{r.shop}</span>
          <span className="text-small text-ink-2 font-mono">{r.code}</span>
        </div>
      ),
    },
    { key: "plan", header: "Plan", width: "8rem", cell: (r) => PLANS[r.type].label },
    { key: "starts", header: "Started", width: "8rem", cell: (r) => r.starts },
    {
      key: "expires",
      header: "Expires",
      width: "8rem",
      cell: (r) => <span data-testid="plan-expires">{r.expires ?? "—"}</span>,
    },
    {
      key: "standing",
      header: "State",
      width: "13rem",
      cell: (r) => <Badge tone={r.standing.tone}>{r.standing.label}</Badge>,
    },
    { key: "action", header: "Action", width: "8rem", cell: renew },
  ];

  const empty = (
    <EmptyState
      title="No plans yet"
      message={
        filter === "all"
          ? "A shop's plan shows here once its application is activated."
          : `No ${filter} plans.`
      }
    />
  );

  return (
    <section aria-labelledby="plans-heading" className="flex flex-col gap-3" data-testid="plans">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h2 id="plans-heading" className="text-h3">
          Plans
        </h2>
        <div className="sm:w-80">
          <SegmentedControl
            label="Plan type"
            options={[
              { value: "all", label: "All" },
              { value: "monthly", label: "Monthly" },
              { value: "lifetime", label: "Lifetime" },
            ]}
            value={shown}
            onChange={(v) => {
              setShown(v);
              startSwitch(() => {
                router.push(href(v), { scroll: false });
              });
            }}
          />
        </div>
      </div>
      <div
        className="duration-quiet flex flex-col gap-3 transition-opacity ease-out"
        style={{ opacity: switching ? 0.6 : 1 }}
        aria-busy={switching}
        data-testid="plans-list"
        data-filter={filter}
      >
        {plans.length === 0 ? (
          <Card>{empty}</Card>
        ) : desktop ? (
          <Table
            caption="Plans, soonest expiry first"
            columns={columns}
            rows={plans}
            rowKey={(r) => r.shopId}
            rowAttrs={(r) => ({ "data-testid": "plan-row", "data-shop-id": r.shopId })}
            empty={empty}
          />
        ) : (
          // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
          // hydrated, so a press on a card before that waits for the live layout instead of being lost (KI-321).
          <ul
            aria-label="Plans, soonest expiry first"
            className="flex flex-col gap-3"
            inert={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
          >
            {plans.map((r) => (
              <li key={r.shopId} data-testid="plan-row" data-shop-id={r.shopId}>
                <Card className="flex flex-col gap-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col">
                      <span className="font-semibold [overflow-wrap:anywhere]">{r.shop}</span>
                      <span className="text-small text-ink-2 font-mono">{r.code}</span>
                    </div>
                    <Badge tone={r.standing.tone} className="shrink-0">
                      {r.standing.label}
                    </Badge>
                  </div>
                  <p className="text-small text-ink-2">
                    {PLANS[r.type].label} · from {r.starts}
                    {r.expires ? (
                      <>
                        {" "}
                        · expires <span data-testid="plan-expires">{r.expires}</span>
                      </>
                    ) : null}
                  </p>
                  {r.renewable ? <div>{renew(r)}</div> : null}
                </Card>
              </li>
            ))}
          </ul>
        )}
        {hasMore || page > 0 ? (
          <nav aria-label="Pages" className="flex flex-wrap justify-between gap-2">
            {page > 0 ? (
              <Link href={href(filter, page - 1)} className="text-small font-semibold underline">
                Previous page
              </Link>
            ) : (
              <span />
            )}
            {hasMore ? (
              <Link href={href(filter, page + 1)} className="text-small font-semibold underline">
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
      {renewing ? (
        <RenewalDialog
          key={renewing.shopId}
          plan={renewing}
          prices={prices}
          today={today}
          onClose={() => {
            setRenewing(null);
          }}
          onDone={(message) => {
            setRenewing(null);
            toast(message, "success");
            router.refresh();
          }}
        />
      ) : null}
    </section>
  );
}
