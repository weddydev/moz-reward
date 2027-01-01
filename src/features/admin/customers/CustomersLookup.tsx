"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { type Column, Table } from "@/components/ui/Table";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import { formatDate } from "@/lib/format-date";
import { ADMIN_CODE_HINT } from "@/lib/mobile-copy";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { searchCustomersAction } from "./actions";
import {
  CUSTOMER_FILTER_LABELS,
  CUSTOMER_FILTERS,
  CUSTOMER_SEARCH_MAX,
  CUSTOMER_STATE,
  type CustomerFilter,
  customerStateKey,
  displayName,
  memberIdText,
} from "./view";

type Row = {
  userId: string;
  name: string;
  email: string | null;
  memberId: string | null;
  blocked: boolean;
  erased: boolean;
  createdAt: Date;
};
type Cursor = { name: string; id: string };

/** What the last search asked and found ("invalid" = the box holds something that can't be searched). */
type Found = {
  q: string;
  filter: CustomerFilter | "";
  kind: string;
  rows: Row[];
  next: Cursor | null;
};

const detail = (r: Row): string => `/admin/customers/${r.userId}`;

function StateBadge({ r, className = "" }: { r: Row; className?: string }): React.JSX.Element {
  const s = CUSTOMER_STATE[customerStateKey(r)];
  return (
    <Badge tone={s.tone} className={className}>
      {s.label}
    </Badge>
  );
}

/**
 * The admin Customers lookup (P2-13, PRODUCT §16; plan §2, §8): one box (name, email, UK mobile or member ID) and a
 * "Show" filter. It runs through the search action, so what was typed travels in a POST body and never in a URL;
 * the server limits and audits every search. Pages of 20 by name ("Show more"). A table from the desktop
 * breakpoint, cards below; each row opens the customer's page.
 */
export function CustomersLookup({
  phonesAbroad = false,
}: {
  /** DI-02: numbers from the demo countries are searchable too, with their country code. */
  phonesAbroad?: boolean;
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<CustomerFilter | "">("");
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState<"search" | "more" | null>(null);

  async function run(on: { q: string; filter: CustomerFilter | "" }, after: Cursor | null) {
    setBusy(after ? "more" : "search");
    try {
      const sent = await withNetworkGuard(() =>
        searchCustomersAction({ q: on.q, filter: on.filter, after }),
      );
      if (!sent.ok) {
        toast(sent.message, "error");
        return;
      }
      const res = sent.value;
      if (!res.ok) {
        toast(res.error.message, "error");
        return;
      }
      const d = res.data;
      setFound((prev) => ({
        ...on,
        kind: d.kind,
        rows: after && prev ? [...prev.rows, ...d.items] : d.items,
        next: d.next,
      }));
    } finally {
      setBusy(null);
    }
  }

  const columns: ReadonlyArray<Column<Row>> = [
    {
      key: "name",
      header: "Customer",
      width: "34%",
      cell: (r) => (
        <Link
          href={detail(r)}
          className="truncate font-semibold underline-offset-2 hover:underline"
          data-testid="customer-link"
        >
          {displayName(r.name)}
        </Link>
      ),
    },
    {
      key: "email",
      header: "Email",
      width: "30%",
      cell: (r) => <span className="block truncate">{r.email ?? "—"}</span>,
    },
    {
      key: "member",
      header: "Member ID",
      width: "12%",
      cell: (r) => <span className="font-mono">{r.memberId ? memberIdText(r.memberId) : "—"}</span>,
    },
    { key: "joined", header: "Joined", width: "12%", cell: (r) => formatDate(r.createdAt) },
    { key: "state", header: "State", width: "12%", cell: (r) => <StateBadge r={r} /> },
  ];

  const empty = (f: Found): React.JSX.Element =>
    f.kind === "invalid" ? (
      <EmptyState
        title="Nothing to search for"
        message={
          phonesAbroad
            ? `Enter at least 2 letters of a name, a full email address, a mobile number or a 6-character member ID. ${ADMIN_CODE_HINT}`
            : "Enter at least 2 letters of a name, a full email address, a UK mobile number or a 6-character member ID."
        }
      />
    ) : f.kind === "filters" && !f.filter ? (
      <EmptyState
        title="Search for a customer"
        message="Type in the box, or choose what to show."
      />
    ) : (
      <EmptyState
        title="No customers match"
        message="Check the spelling, or try their email address, mobile number or member ID."
      />
    );

  return (
    <div className="flex flex-col gap-4" data-testid="customers-lookup">
      <Card className="p-4">
        <form
          role="search"
          aria-label="Find customers"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void run({ q: q.trim(), filter }, null);
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] lg:items-start">
            <TextField
              label="Search"
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
              maxLength={CUSTOMER_SEARCH_MAX}
              autoComplete="off"
              spellCheck={false}
              hint={
                phonesAbroad
                  ? `Name, email, mobile or member ID. ${ADMIN_CODE_HINT}`
                  : "Name, email, UK mobile or member ID"
              }
              data-testid="customers-search"
            />
            <Select
              label="Show"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value as CustomerFilter | "");
              }}
              options={[
                { value: "", label: "Everyone matching" },
                ...CUSTOMER_FILTERS.map((f) => ({ value: f, label: CUSTOMER_FILTER_LABELS[f] })),
              ]}
              data-testid="customers-filter"
            />
            {/* Level with the fields (58px) rather than with their hints below. */}
            <div className="sm:col-span-2 lg:col-span-1 lg:mt-1.5">
              <Button
                type="submit"
                size={46}
                celebrate={false}
                block
                loading={busy === "search"}
                data-testid="customers-apply"
              >
                Find customers
              </Button>
            </div>
          </div>
        </form>
      </Card>

      <div aria-live="polite" className="flex flex-col gap-4">
        {!found ? (
          <Card data-testid="customers-start">
            <EmptyState
              title="Search for a customer"
              message="Every search is logged. Results show 20 at a time."
            />
          </Card>
        ) : found.rows.length === 0 ? (
          <Card data-testid="customers-empty">{empty(found)}</Card>
        ) : desktop ? (
          <Table
            caption="Customers"
            columns={columns}
            rows={found.rows}
            rowKey={(r) => r.userId}
            rowAttrs={(r) => ({ "data-testid": "customer-row", "data-user-id": r.userId })}
            empty={empty(found)}
          />
        ) : (
          // Results come from a search, so today the server never sends these cards; the gate keeps KI-321's rule if it
          // ever does (a desktop's server cards are inert until React swaps in the table, so a tap isn't lost).
          <ul
            aria-label="Customers"
            className="flex flex-col gap-3"
            inert={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
          >
            {found.rows.map((r) => (
              <li key={r.userId} data-testid="customer-row" data-user-id={r.userId}>
                <Link
                  href={detail(r)}
                  className="pressable block rounded-[24px]"
                  data-testid="customer-link"
                >
                  <Card className="flex items-center gap-3 p-4">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="font-semibold [overflow-wrap:anywhere]">
                        {displayName(r.name)}
                      </span>
                      <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                        {r.email ?? "No email"}
                        {r.memberId ? (
                          <>
                            {" "}
                            · <span className="font-mono">{memberIdText(r.memberId)}</span>
                          </>
                        ) : null}
                      </span>
                    </div>
                    <StateBadge r={r} className="shrink-0" />
                    <Icon icon={ChevronRight} className="text-ink-2 shrink-0" />
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {found?.next ? (
        <Button
          variant="ghost"
          size={46}
          className="self-center"
          loading={busy === "more"}
          onClick={() => {
            if (!busy) void run({ q: found.q, filter: found.filter }, found.next);
          }}
          data-testid="customers-more"
        >
          Show more
        </Button>
      ) : null}
    </div>
  );
}
