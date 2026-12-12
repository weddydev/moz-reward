"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FiltersDisclosure } from "@/components/ui/FiltersDisclosure";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { type Column, Table } from "@/components/ui/Table";
import { TextField } from "@/components/ui/TextField";
import { categoryLabel } from "@/features/landing/view";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { SHOP_STATUS, SHOP_STATUS_FILTERS } from "./view";

export type ShopRowView = {
  id: string;
  name: string;
  /** The registered name when the shop trades under another, else null. */
  legalName: string | null;
  shopCode: string;
  category: string;
  /** "Manchester · M4" or "—". */
  place: string;
  status: ShopStatus;
};

export type ShopsForm = {
  status: string;
  plan: string;
  region: string;
  category: string;
  q: string;
};

/**
 * The admin Shops list (P2-12, PRODUCT §16; plan §4): filters (status, plan for the admin owner, postcode area,
 * category) and a search on names and the shop code, in a plain GET form so the URL is the state (a refresh or a
 * shared link opens the same view). Keyset pages of 50 by name. A table from the desktop breakpoint, cards below.
 */
export function ShopsBoard({
  form,
  categories,
  canFilterPlan,
  rows,
  nextHref,
  firstHref,
  paged,
}: {
  form: ShopsForm;
  categories: string[];
  canFilterPlan: boolean;
  rows: ShopRowView[];
  nextHref: string | null;
  firstHref: string;
  paged: boolean;
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const filtered = Object.values(form).some(Boolean);
  const detail = (r: ShopRowView): string => `/admin/shops/${r.id}`;

  const columns: ReadonlyArray<Column<ShopRowView>> = [
    {
      key: "name",
      header: "Shop",
      width: "34%",
      cell: (r) => (
        <span className="flex min-w-0 flex-col">
          <Link
            href={detail(r)}
            className="truncate font-semibold underline-offset-2 hover:underline"
            data-testid="shop-link"
          >
            {r.name}
          </Link>
          {r.legalName ? (
            <span className="text-small text-ink-2 truncate">{r.legalName}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "code",
      header: "Code",
      width: "12%",
      cell: (r) => <span className="font-mono">{r.shopCode}</span>,
    },
    { key: "category", header: "Category", width: "18%", cell: (r) => categoryLabel(r.category) },
    { key: "place", header: "Town", width: "20%", cell: (r) => r.place },
    {
      key: "status",
      header: "Status",
      width: "16%",
      cell: (r) => <Badge tone={SHOP_STATUS[r.status].tone}>{SHOP_STATUS[r.status].label}</Badge>,
    },
  ];

  const empty = filtered ? (
    <EmptyState
      title="No shops match"
      message="Try fewer filters or a different search."
      action={
        <Link
          href="/admin/shops"
          className="text-small pressable hit-44 font-semibold underline underline-offset-2"
          data-testid="shops-clear"
        >
          Clear filters
        </Link>
      }
    />
  ) : (
    <EmptyState
      title="No shops yet"
      message="Shops show here once their application is approved."
    />
  );

  return (
    <div className="flex flex-col gap-4" data-testid="shops-board">
      <Card className="p-4">
        <form method="get" action="/admin/shops" role="search" aria-label="Find shops">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))_auto] lg:items-start">
            <TextField
              label="Search"
              name="q"
              type="search"
              defaultValue={form.q}
              maxLength={80}
              hint="Name or shop code"
              data-testid="shops-search"
            />
            <FiltersDisclosure
              active={[form.status, form.plan, form.region, form.category].filter(Boolean).length}
            >
              <Select
                label="Status"
                name="status"
                defaultValue={form.status}
                options={[
                  { value: "", label: "Any status" },
                  ...SHOP_STATUS_FILTERS.map((s) => ({ value: s, label: SHOP_STATUS[s].label })),
                ]}
                data-testid="shops-status"
              />
              {canFilterPlan ? (
                <Select
                  label="Plan"
                  name="plan"
                  defaultValue={form.plan}
                  options={[
                    { value: "", label: "Any plan" },
                    { value: "monthly", label: "Monthly" },
                    { value: "lifetime", label: "Lifetime" },
                  ]}
                  data-testid="shops-plan"
                />
              ) : null}
              <TextField
                label="Postcode area"
                name="region"
                defaultValue={form.region}
                maxLength={2}
                autoCapitalize="characters"
                hint="e.g. M or SW"
                data-testid="shops-region"
              />
              <Select
                label="Category"
                name="category"
                defaultValue={form.category}
                options={[
                  { value: "", label: "Any category" },
                  ...categories.map((c) => ({ value: c, label: categoryLabel(c) })),
                ]}
                data-testid="shops-category"
              />
            </FiltersDisclosure>
            {/* Level with the fields (58px) rather than with their hints below. Below md it stays out of the
                fold (the search box needs it) but sizes to its label, as the audit page's Apply, rather than
                a full-width bar under folded filters (P4-C close design review L1). */}
            <div className="justify-self-start md:justify-self-stretch lg:mt-1.5">
              <Button type="submit" size={46} celebrate={false} block data-testid="shops-apply">
                Show shops
              </Button>
            </div>
          </div>
        </form>
      </Card>

      {rows.length === 0 ? (
        <Card data-testid="shops-empty">{empty}</Card>
      ) : desktop ? (
        <Table
          caption="Shops"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          rowAttrs={(r) => ({ "data-testid": "shop-row", "data-shop-id": r.id })}
          empty={empty}
        />
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
        // hydrated, so a tap on a card as the table replaces it waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Shops"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {rows.map((r) => (
            <li key={r.id} data-testid="shop-row" data-shop-id={r.id}>
              <Link
                href={detail(r)}
                className="pressable block rounded-[24px]"
                data-testid="shop-link"
              >
                <Card className="flex items-center gap-3 p-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-semibold [overflow-wrap:anywhere]">{r.name}</span>
                    <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                      <span className="font-mono">{r.shopCode}</span> · {categoryLabel(r.category)}{" "}
                      · {r.place}
                    </span>
                  </div>
                  <Badge tone={SHOP_STATUS[r.status].tone} className="shrink-0">
                    {SHOP_STATUS[r.status].label}
                  </Badge>
                  <Icon icon={ChevronRight} className="text-ink-2 shrink-0" />
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {nextHref || paged ? (
        <nav aria-label="Pages" className="flex flex-wrap justify-between gap-2">
          {paged ? (
            <Link
              href={firstHref}
              className="text-small pressable hit-44 font-semibold underline underline-offset-2"
            >
              Back to the start
            </Link>
          ) : (
            <span />
          )}
          {nextHref ? (
            <Link
              href={nextHref}
              className="text-small pressable hit-44 font-semibold underline underline-offset-2"
              data-testid="shops-next"
            >
              Next 50 shops
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
