"use client";

import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FiltersDisclosure } from "@/components/ui/FiltersDisclosure";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { type Column, Table } from "@/components/ui/Table";
import { Tabs } from "@/components/ui/Tabs";
import { TextField } from "@/components/ui/TextField";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import {
  EMPTY_TEXT,
  FLAG_SEVERITIES,
  FLAG_STATUS_TABS,
  type FlagSeverityKey,
  type FlagStatusKey,
  type FraudForm,
  filtered,
  fraudHref,
  RULE_OPTIONS,
  SEVERITY,
  STATUS_TAB_LABEL,
} from "./view";

export type FraudRowView = {
  id: string;
  severity: FlagSeverityKey;
  rule: string;
  /** The shop's trading name, or "—" for a flag about an account. */
  shop: string;
  /** "7 Nov 2026, 14:05". */
  created: string;
  createdIso: string;
  status: { label: string; tone: BadgeTone };
  failed: boolean;
};

/**
 * The fraud monitor's queue (P4-08 plan §6; PRODUCT §16): Open / Dismissed / Confirmed tabs, filters (severity,
 * rule, date range; a shop filter arrives from a flag's page) in a plain GET form, so the URL is the state. Newest
 * first, 50 a page. A table from the desktop breakpoint, cards below; every row opens the flag. Pending actions and
 * `action_failed` read as such (M8).
 */
export function FraudBoard({
  form,
  shopName,
  rows,
  nextHref,
  paged,
}: {
  form: FraudForm;
  /** The filtered shop's name, when the list is filtered by shop. */
  shopName: string | null;
  rows: FraudRowView[];
  nextHref: string | null;
  paged: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const [shown, setShown] = useState<FlagStatusKey>(form.status);
  const [lastTab, setLastTab] = useState<FlagStatusKey>(form.status);
  const [switching, startSwitch] = useTransition();
  if (lastTab !== form.status) {
    setLastTab(form.status);
    setShown(form.status);
  }
  const detail = (r: FraudRowView): string => `/admin/fraud/${r.id}`;
  const label = STATUS_TAB_LABEL[form.status];

  const columns: ReadonlyArray<Column<FraudRowView>> = [
    {
      key: "severity",
      header: "Severity",
      width: "12%",
      cell: (r) => <Badge tone={SEVERITY[r.severity].tone}>{SEVERITY[r.severity].label}</Badge>,
    },
    {
      key: "rule",
      header: "Rule",
      width: "36%",
      cell: (r) => (
        <Link
          href={detail(r)}
          className="font-semibold [overflow-wrap:anywhere] underline-offset-2 hover:underline"
          data-testid="fraud-link"
        >
          {r.rule}
        </Link>
      ),
    },
    { key: "shop", header: "Shop", width: "20%", cell: (r) => r.shop },
    {
      key: "created",
      header: "Raised",
      width: "16%",
      cell: (r) => <time dateTime={r.createdIso}>{r.created}</time>,
    },
    {
      key: "status",
      header: "Status",
      width: "16%",
      cell: (r) => (
        <Badge tone={r.status.tone}>
          <span data-testid="fraud-status">{r.status.label}</span>
        </Badge>
      ),
    },
  ];

  const empty = filtered(form) ? (
    <EmptyState
      title="No flags match"
      message="Try fewer filters."
      action={
        <Link
          href={fraudHref({ ...form, severity: "", rule: "", shop: "", from: "", to: "" })}
          className="text-small pressable hit-44 font-semibold underline underline-offset-2"
          data-testid="fraud-clear"
        >
          Clear filters
        </Link>
      }
    />
  ) : (
    <EmptyState title={EMPTY_TEXT[form.status].title} message={EMPTY_TEXT[form.status].message} />
  );

  return (
    <Tabs
      label="Flags"
      items={FLAG_STATUS_TABS.map((value) => ({ value, label: STATUS_TAB_LABEL[value] }))}
      value={shown}
      onChange={(v) => {
        setShown(v);
        startSwitch(() => {
          router.push(fraudHref({ ...form, status: v }), { scroll: false });
        });
      }}
    >
      <div
        className="duration-quiet flex flex-col gap-4 transition-opacity ease-out"
        style={{ opacity: switching ? 0.6 : 1 }}
        aria-busy={switching}
        data-testid="fraud-board"
        data-tab={form.status}
      >
        <Card className="p-4">
          <form method="get" action="/admin/fraud" role="search" aria-label="Filter flags">
            {form.status !== "open" ? (
              <input type="hidden" name="status" value={form.status} />
            ) : null}
            {form.shop ? <input type="hidden" name="shop" value={form.shop} /> : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] lg:items-start">
              <FiltersDisclosure
                active={[form.severity, form.rule, form.from, form.to].filter(Boolean).length}
                submit={
                  // Every field folds below md, so the button folds with them (FiltersDisclosure `submit`).
                  // Level with the fields (58px) rather than with their hints below.
                  <div className="lg:mt-1.5">
                    <Button
                      type="submit"
                      size={46}
                      celebrate={false}
                      block
                      data-testid="fraud-apply"
                    >
                      Show flags
                    </Button>
                  </div>
                }
              >
                <Select
                  label="Severity"
                  name="severity"
                  defaultValue={form.severity}
                  options={[
                    { value: "", label: "Any severity" },
                    ...FLAG_SEVERITIES.map((s) => ({ value: s, label: SEVERITY[s].label })),
                  ]}
                  data-testid="fraud-severity"
                />
                <Select
                  label="Rule"
                  name="rule"
                  defaultValue={form.rule}
                  options={[{ value: "", label: "Any rule" }, ...RULE_OPTIONS]}
                  data-testid="fraud-rule"
                />
                <TextField
                  label="From"
                  name="from"
                  type="date"
                  defaultValue={form.from}
                  data-testid="fraud-from"
                />
                <TextField
                  label="To"
                  name="to"
                  type="date"
                  defaultValue={form.to}
                  data-testid="fraud-to"
                />
              </FiltersDisclosure>
            </div>
          </form>
          {form.shop ? (
            <p
              className="text-small mt-3 flex flex-wrap items-center gap-2"
              data-testid="fraud-shop"
            >
              <span>
                Only flags about <strong>{shopName ?? "one shop"}</strong>.
              </span>
              <Link
                href={fraudHref({ ...form, shop: "" })}
                className="pressable hit-44 inline-flex items-center gap-1 font-semibold underline underline-offset-2"
              >
                <Icon icon={X} size={16} />
                Every shop
              </Link>
            </p>
          ) : null}
        </Card>

        {rows.length === 0 ? (
          <Card data-testid="fraud-empty">{empty}</Card>
        ) : desktop ? (
          <Table
            caption={`${label} flags`}
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            rowAttrs={(r) => ({
              "data-testid": "fraud-row",
              "data-flag-id": r.id,
              ...(r.failed ? { "data-failed": "" } : {}),
            })}
            empty={empty}
          />
        ) : (
          // Cards until hydrated are inert, so a tap as the table replaces them isn't lost (KI-321).
          <ul
            aria-label={`${label} flags`}
            className="flex flex-col gap-3"
            inert={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
          >
            {rows.map((r) => (
              <li
                key={r.id}
                data-testid="fraud-row"
                data-flag-id={r.id}
                {...(r.failed ? { "data-failed": "" } : {})}
              >
                <Link
                  href={detail(r)}
                  className="pressable block rounded-[24px]"
                  data-testid="fraud-link"
                >
                  <Card className="flex items-center gap-3 p-4">
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone={SEVERITY[r.severity].tone}>{SEVERITY[r.severity].label}</Badge>
                        <Badge tone={r.status.tone}>
                          <span data-testid="fraud-status">{r.status.label}</span>
                        </Badge>
                      </span>
                      <span className="font-semibold [overflow-wrap:anywhere]">{r.rule}</span>
                      <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                        {r.shop} · <time dateTime={r.createdIso}>{r.created}</time>
                      </span>
                    </div>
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
                href={fraudHref(form)}
                className="text-small pressable hit-44 font-semibold underline underline-offset-2"
              >
                Back to the newest
              </Link>
            ) : (
              <span />
            )}
            {nextHref ? (
              <Link
                href={nextHref}
                className="text-small pressable hit-44 font-semibold underline underline-offset-2"
                data-testid="fraud-next"
              >
                Next 50 flags
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
    </Tabs>
  );
}
