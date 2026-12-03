"use client";

import { Download, RotateCw } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { type Column, Table } from "@/components/ui/Table";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import {
  formatDay,
  type PlanType,
  RENEWAL_MONTHS,
  type RenewalInput,
  renewedExpiry,
} from "@/lib/billing";
import { PLANS } from "@/lib/registration-fields";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { parsePounds, poundsText } from "../billing-view";
import { recordRenewalAction } from "./actions";

export type PlanRowView = {
  shopId: string;
  shop: string;
  code: string;
  type: PlanType;
  /** "3 Dec 2026". */
  starts: string;
  expires: string | null;
  expiresOn: string | null;
  standing: { tone: BadgeTone; label: string };
  renewable: boolean;
};

export type InvoiceRowView = {
  id: string;
  number: string;
  shop: string;
  issued: string;
  amount: string;
  pdfReady: boolean;
};

type Filter = "all" | PlanType;
type Method = RenewalInput["payment"]["method"];

const METHODS: ReadonlyArray<{ value: Method; label: string }> = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "card", label: "Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

const FIELD_OF: Readonly<Record<string, string>> = {
  months: "months",
  paidOn: "paidOn",
  "payment.paidOn": "paidOn",
  "payment.amountPence": "amount",
  "payment.method": "method",
  "payment.reference": "reference",
};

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
}: {
  filter: Filter;
  plans: PlanRowView[];
  page: number;
  hasMore: boolean;
  today: string;
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const desktop = useMediaQuery(DESKTOP_QUERY);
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
        className="flex flex-col gap-3 transition-opacity"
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
          <ul aria-label="Plans, soonest expiry first" className="flex flex-col gap-3">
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

function RenewalDialog({
  plan,
  today,
  onClose,
  onDone,
}: {
  plan: PlanRowView;
  today: string;
  onClose: () => void;
  onDone: (message: string) => void;
}): React.JSX.Element {
  const formId = useId();
  // One per dialog: a retry after a lost answer, or a double submit, records the renewal once (CR-H1).
  const [requestId] = useState(() => crypto.randomUUID());
  const [months, setMonths] = useState("1");
  const [amount, setAmount] = useState(poundsText(PLANS.monthly.pricePence));
  const [method, setMethod] = useState<Method>("bank_transfer");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const n = Number(months);
  const preview = plan.expiresOn ? formatDay(renewedExpiry(plan.expiresOn, n, today)) : null;

  async function save(): Promise<void> {
    const amountPence = parsePounds(amount);
    if (amountPence === null) {
      setErrors({ amount: "Enter the amount paid in pounds, like 19.00." });
      setTries((t) => t + 1);
      return;
    }
    setBusy(true);
    try {
      const res = await recordRenewalAction({
        shopId: plan.shopId,
        requestId,
        months: n,
        payment: { amountPence, method, reference: reference.trim() || null, paidOn },
      });
      if (res.ok) {
        onDone(
          `Renewal recorded for ${plan.shop}: now until ${formatDay(res.data.expiresOn)}. Invoice ${res.data.invoiceNumber}.`,
        );
        return;
      }
      const fields: Record<string, string | undefined> = {};
      for (const [key, messages] of Object.entries(res.error.fieldErrors ?? {})) {
        const field = FIELD_OF[key];
        if (field && !fields[field]) fields[field] = messages[0];
      }
      setErrors(fields);
      setFormError(Object.keys(fields).length > 0 ? null : res.error.message);
      setTries((t) => t + 1);
    } catch {
      // Offline or a server error (CR-M1): say so; the same request id makes a retry safe.
      setFormError(networkErrorMessage());
      setTries((t) => t + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Record a renewal for ${plan.shop}`}
      description={
        plan.expires
          ? `The plan runs until ${plan.expires}. A renewal adds months from that date, or from today if it has passed.`
          : undefined
      }
      footer={
        <Button block type="submit" form={formId} loading={busy} data-testid="renewal-save">
          Record payment
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        noValidate
        data-testid="renewal-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <Select
          label="Months"
          options={Array.from({ length: RENEWAL_MONTHS.max }, (_, i) => ({
            value: String(i + 1),
            label: i === 0 ? "1 month" : `${String(i + 1)} months`,
          }))}
          value={months}
          onChange={(e) => {
            setMonths(e.target.value);
            setAmount(poundsText(PLANS.monthly.pricePence * Number(e.target.value)));
            setErrors({});
          }}
          error={errors["months"]}
          errorKey={tries}
          hint={preview ? `New expiry: ${preview}.` : undefined}
          data-testid="renewal-months"
        />
        <TextField
          label="Amount paid (£)"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setErrors({});
          }}
          error={errors["amount"]}
          errorKey={tries}
          data-testid="renewal-amount"
        />
        <Select
          label="Payment method"
          options={METHODS}
          value={method}
          onChange={(e) => {
            setMethod(e.target.value as Method);
          }}
          error={errors["method"]}
          errorKey={tries}
        />
        <TextField
          label="Payment reference (optional)"
          autoComplete="off"
          maxLength={80}
          value={reference}
          onChange={(e) => {
            setReference(e.target.value);
          }}
          error={errors["reference"]}
          errorKey={tries}
          data-testid="renewal-reference"
        />
        <TextField
          label="Paid on"
          type="date"
          max={today}
          value={paidOn}
          onChange={(e) => {
            setPaidOn(e.target.value);
            setErrors({});
          }}
          error={errors["paidOn"]}
          errorKey={tries}
          data-testid="renewal-paid-on"
        />
        {formError ? (
          <p role="alert" className="text-small text-danger" data-testid="renewal-error">
            {formError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/** The latest invoices with their PDFs (admin owner/finance); a PDF still being made says so, and the link asks again. */
export function InvoicesList({ invoices }: { invoices: InvoiceRowView[] }): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const link = (r: InvoiceRowView): React.JSX.Element => (
    <a
      href={`/api/admin/invoices/${r.id}`}
      className="text-small inline-flex items-center gap-1 font-semibold underline underline-offset-2"
      aria-label={`Download invoice ${r.number} (PDF)`}
      data-testid="invoice-download"
    >
      <Icon icon={Download} size={16} />
      {r.pdfReady ? "PDF" : "PDF (preparing)"}
    </a>
  );
  const columns: ReadonlyArray<Column<InvoiceRowView>> = [
    {
      key: "number",
      header: "Invoice",
      width: "9rem",
      cell: (r) => <span className="font-mono">{r.number}</span>,
    },
    {
      key: "shop",
      header: "Shop",
      width: "35%",
      cell: (r) => <span className="block truncate">{r.shop}</span>,
    },
    { key: "issued", header: "Issued", width: "8rem", cell: (r) => r.issued },
    {
      key: "amount",
      header: "Amount",
      width: "7rem",
      numeric: true,
      align: "right",
      cell: (r) => r.amount,
    },
    { key: "pdf", header: "Download", width: "10rem", cell: link },
  ];
  const empty = <EmptyState title="No invoices yet" message="Each recorded payment issues one." />;
  return (
    <SettingsCard title="Invoices" description="The latest 50, newest first." testId="invoices">
      {invoices.length === 0 ? (
        empty
      ) : desktop ? (
        <Table
          caption="Latest invoices"
          columns={columns}
          rows={invoices}
          rowKey={(r) => r.id}
          rowAttrs={(r) => ({ "data-testid": "invoice-row", "data-invoice-id": r.id })}
          empty={empty}
        />
      ) : (
        <ul aria-label="Latest invoices" className="flex flex-col gap-3">
          {invoices.map((r) => (
            <li
              key={r.id}
              className="border-line flex flex-col gap-1 border-b pb-3 last:border-b-0 last:pb-0"
              data-testid="invoice-row"
              data-invoice-id={r.id}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{r.number}</span>
                <span className="tabular-nums">{r.amount}</span>
              </div>
              <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                {r.shop} · {r.issued}
              </span>
              <div>{link(r)}</div>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}
