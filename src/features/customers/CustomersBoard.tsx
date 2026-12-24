"use client";

import { Search, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { TransitionLink } from "@/components/motion";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Select } from "@/components/ui/Select";
import { type Column, Table } from "@/components/ui/Table";
import { Tabs } from "@/components/ui/Tabs";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import {
  CUSTOMER_PAGE_SIZE,
  CUSTOMER_SEGMENTS,
  CUSTOMER_SORTS,
  type CustomerCursor,
  type CustomerSegment,
  type CustomerSort,
} from "@/lib/customers";
import { formatDateTime } from "@/lib/format-date";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import type { CustomerRow } from "@/server/repos/customers";
import { customerDirectoryAction } from "./actions";
import { customersHref } from "./params";
import { type CustomerView, customerView, SEGMENT_LABELS, SORT_LABELS, segmentEmpty } from "./view";

type Counts = Record<CustomerSegment, number>;

/** A search the team ran (on one segment and sort): its own rows and pages, until it is cleared. */
type Found = {
  q: string;
  segment: CustomerSegment;
  sort: CustomerSort;
  rows: CustomerRow[];
  next: CustomerCursor | null;
};

type Page = { rows: CustomerRow[]; next: CustomerCursor | null; searchTooShort: boolean };

function StatusBadge({ v }: { v: CustomerView }): React.JSX.Element | null {
  if (!v.statusLabel) return null;
  return <Badge tone={v.status === "left" ? "warning" : "neutral"}>{v.statusLabel}</Badge>;
}

const profileHref = (id: string): string => `/dashboard/customers/${id}`;

/**
 * The Customers page's list (P2-03, PRODUCT §14, DESIGN §15 screen 16): segment tabs and the sort live in the URL
 * (the server reads the first page); the search runs through the directory action, so what was typed (maybe a
 * phone number) travels in a POST body and never in a URL. A table from 1024 px, cards below; each member opens
 * their profile. More rows come a page at a time ("Show more"). The phone number is never in the list: it is
 * revealed (and logged) on the profile.
 */
export function CustomersBoard({
  shopId,
  segment,
  sort,
  counts,
  topAsOf,
  rows,
  next,
  now,
  country,
  actions,
}: {
  shopId: string;
  segment: CustomerSegment;
  sort: CustomerSort;
  counts: Counts;
  /** When the Top 10% set was ranked (nightly snapshot, or live). */
  topAsOf: Date;
  rows: CustomerRow[];
  next: CustomerCursor | null;
  /** The server's clock for the first render, so "2 days ago" reads the same before and after hydration. */
  now: Date;
  /** DI-03: the shop's country: its members' dates are on its calendar (none: the UK). */
  country?: string;
  /** Beside the sort (the owner's Export CSV); the page header's corner belongs to the shell's Scan button. */
  actions?: React.ReactNode;
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [switching, startSwitch] = useTransition();
  const [shown, setShown] = useState<CustomerSegment>(segment);
  const [lastSegment, setLastSegment] = useState(segment);
  if (lastSegment !== segment) {
    setLastSegment(segment);
    setShown(segment);
  }

  // Extra pages of the unsearched list (reset when the server sends a new first page).
  const [more, setMore] = useState<{ rows: CustomerRow[]; next: CustomerCursor | null } | null>(
    null,
  );
  const [lastRows, setLastRows] = useState(rows);
  if (lastRows !== rows) {
    setLastRows(rows);
    setMore(null);
  }
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [tooShort, setTooShort] = useState(false);
  const [busy, setBusy] = useState(false);
  // The time the rows were read: the server's for the first render, then each answer's.
  const [clock, setClock] = useState(now);

  const run = useCallback(
    async (
      q: string,
      after: CustomerCursor | null,
      on: { segment: CustomerSegment; sort: CustomerSort },
    ): Promise<Page | null> => {
      setBusy(true);
      try {
        const res = await customerDirectoryAction({
          shopId,
          segment: on.segment,
          sort: on.sort,
          q,
          after,
          limit: CUSTOMER_PAGE_SIZE,
        });
        if (!res.ok) {
          toast(res.error.message, "error");
          return null;
        }
        setClock(new Date());
        return res.data;
      } finally {
        setBusy(false);
      }
    },
    [shopId],
  );

  const search = async (q: string): Promise<void> => {
    const text = q.trim();
    if (text === "") {
      setFound(null);
      setTooShort(false);
      return;
    }
    const page = await run(text, null, { segment, sort });
    if (!page) return;
    setTooShort(page.searchTooShort);
    setFound(
      page.searchTooShort ? null : { q: text, segment, sort, rows: page.rows, next: page.next },
    );
  };

  const showMore = async (): Promise<void> => {
    if (found) {
      if (!found.next) return;
      const page = await run(found.q, found.next, { segment: found.segment, sort: found.sort });
      if (page) setFound({ ...found, rows: [...found.rows, ...page.rows], next: page.next });
      return;
    }
    const after = more ? more.next : next;
    if (!after) return;
    const page = await run("", after, { segment, sort });
    if (page) setMore({ rows: [...(more?.rows ?? []), ...page.rows], next: page.next });
  };

  const list = found ? found.rows : [...rows, ...(more?.rows ?? [])];
  const nextCursor = found ? found.next : more ? more.next : next;
  const views = list.map((r) => customerView(r, clock, country));

  // A segment or sort change moves the URL (the server reads the list); a search showing runs again on it.
  const go = (s: CustomerSegment, o: CustomerSort): void => {
    startSwitch(() => {
      router.push(customersHref(pathname, s, o), { scroll: false });
    });
    if (!found) return;
    const q = found.q;
    void run(q, null, { segment: s, sort: o }).then((page) => {
      if (page) setFound({ q, segment: s, sort: o, rows: page.rows, next: page.next });
    });
  };

  const columns: ReadonlyArray<Column<CustomerView>> = [
    {
      key: "name",
      header: "Customer",
      width: "28%",
      cell: (v) => (
        <div className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-semibold" data-testid="customer-name">
              {v.name}
            </span>
            <StatusBadge v={v} />
          </span>
          <span className="text-small text-ink-2 font-mono" data-testid="customer-member-id">
            {v.memberId ?? "—"}
          </span>
        </div>
      ),
    },
    {
      key: "phone",
      header: "Phone",
      width: "7rem",
      cell: () => <span className="text-ink-2">Hidden</span>,
    },
    {
      key: "visits",
      header: "Visits",
      width: "5rem",
      numeric: true,
      align: "right",
      cell: (v) => v.visits,
    },
    {
      key: "last",
      header: "Last visit",
      width: "9rem",
      cell: (v) => (
        <span className="flex flex-col">
          <span>{v.lastVisit}</span>
          {v.lastVisitAgo ? <span className="text-small text-ink-2">{v.lastVisitAgo}</span> : null}
        </span>
      ),
    },
    {
      key: "spend",
      header: "Total spend",
      width: "8rem",
      numeric: true,
      align: "right",
      cell: (v) => v.spend,
    },
    {
      key: "progress",
      header: "Next reward",
      width: "11rem",
      cell: (v) => (
        <span className="flex flex-col gap-1">
          <span className="text-small">{v.progressPercent}%</span>
          <ProgressBar value={v.progressPercent / 100} label={`${v.name}: ${v.progressLabel}`} />
        </span>
      ),
    },
    { key: "joined", header: "Joined", width: "8rem", cell: (v) => v.joined },
  ];

  const empty = found ? (
    <EmptyState
      title="No members found"
      message="Try a full name, a member ID like K7Q-42M, or the whole phone number."
    />
  ) : (
    <EmptyState title={segmentEmpty(segment).title} message={segmentEmpty(segment).message} />
  );

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        className="flex flex-col gap-2 sm:flex-row sm:items-start"
        onSubmit={(e) => {
          e.preventDefault();
          void search(typed);
        }}
      >
        <TextField
          label="Search members"
          hint="Name (3+ characters; 2 in Chinese, Japanese or Korean), member ID or the whole phone number."
          className="min-w-0 flex-1"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            if (tooShort) setTooShort(false);
          }}
          error={
            tooShort
              ? "Type 3 or more letters or numbers (2 in Chinese, Japanese or Korean), a member ID or a phone number."
              : undefined
          }
          autoComplete="off"
          enterKeyHint="search"
          inputMode="search"
          data-testid="customers-search"
        />
        {/* Level with the field (58px) rather than with its hint below. */}
        <div className="flex gap-2 sm:mt-1.5">
          <Button
            type="submit"
            size={46}
            icon={<Icon icon={Search} size={18} />}
            loading={busy && typed.trim() !== ""}
          >
            Search
          </Button>
          {found ? (
            <Button
              size={46}
              variant="ghost"
              icon={<Icon icon={X} size={18} />}
              onClick={() => {
                setTyped("");
                setFound(null);
              }}
              data-testid="customers-search-clear"
            >
              Clear
            </Button>
          ) : null}
        </div>
      </form>

      <Tabs
        label="Segments"
        items={CUSTOMER_SEGMENTS.map((value) => ({
          value,
          label: SEGMENT_LABELS[value],
          count: counts[value],
        }))}
        value={shown}
        onChange={(s) => {
          setShown(s);
          go(s, sort);
        }}
      >
        <div
          className="duration-quiet flex flex-col gap-3 transition-opacity ease-out"
          style={{ opacity: switching ? 0.6 : 1 }}
          aria-busy={switching || busy}
          data-testid="customers-board"
          data-segment={segment}
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="text-small text-ink-2" data-testid="customers-caption">
              {found
                ? `Results for “${found.q}”`
                : segment === "top"
                  ? `Top 10% by spend over the last 90 days, as of ${formatDateTime(topAsOf, country)}.`
                  : `${SEGMENT_LABELS[segment]}: ${counts[segment].toLocaleString("en-GB")}`}
            </p>
            <div className="flex flex-wrap items-end gap-3">
              {actions}
              <Select
                label="Sort by"
                className="w-44"
                value={sort}
                options={CUSTOMER_SORTS.map((value) => ({ value, label: SORT_LABELS[value] }))}
                onChange={(e) => {
                  go(segment, e.target.value as CustomerSort);
                }}
                data-testid="customers-sort"
              />
            </div>
          </div>

          {views.length === 0 ? (
            <Card data-testid="customers-empty">{empty}</Card>
          ) : desktop ? (
            <div data-testid="customers-list">
              <Table
                caption={found ? "Search results" : SEGMENT_LABELS[segment]}
                columns={columns}
                rows={views}
                rowKey={(v) => v.id}
                onRowClick={(v) => {
                  router.push(profileHref(v.id));
                }}
                rowLabel={(v) => `Open ${v.name}`}
                rowAttrs={(v) => ({
                  "data-testid": "customer-row",
                  "data-membership-id": v.id,
                  "data-status": v.status,
                })}
                empty={empty}
              />
            </div>
          ) : (
            // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
            // hydrated, so a tap on a card as the table replaces it waits for the live layout instead of being lost (KI-321).
            <ul
              aria-label={found ? "Search results" : SEGMENT_LABELS[segment]}
              className="flex flex-col gap-3"
              data-testid="customers-list"
              inert={!hydrated}
              data-hydrating={hydrated ? undefined : ""}
            >
              {views.map((v) => (
                <li
                  key={v.id}
                  data-testid="customer-row"
                  data-membership-id={v.id}
                  data-status={v.status}
                >
                  <TransitionLink href={profileHref(v.id)} className="block rounded-[24px]">
                    <Card className="flex flex-col gap-3 p-4">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-h3 truncate" data-testid="customer-name">
                          {v.name}
                        </span>
                        {v.memberId ? (
                          <span
                            className="text-small text-ink-2 font-mono"
                            data-testid="customer-member-id"
                          >
                            {v.memberId}
                          </span>
                        ) : null}
                        <StatusBadge v={v} />
                      </div>
                      <dl className="text-small grid grid-cols-3 gap-2">
                        <div>
                          <dt className="text-ink-2">Visits</dt>
                          <dd className="font-semibold tabular-nums">{v.visits}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-2">Spend</dt>
                          <dd className="font-semibold tabular-nums">{v.spend}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-2">Last visit</dt>
                          <dd className="font-semibold">{v.lastVisitAgo ?? "—"}</dd>
                        </div>
                      </dl>
                      <ProgressBar
                        value={v.progressPercent / 100}
                        label={`${v.name}: ${v.progressLabel}`}
                      />
                    </Card>
                  </TransitionLink>
                </li>
              ))}
            </ul>
          )}
          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                size={46}
                loading={busy}
                onClick={() => void showMore()}
                data-testid="customers-more"
              >
                Show more
              </Button>
            </div>
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}
