"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { networkErrorMessage } from "@/features/auth/network";
import { formatDay, RENEWAL_MONTHS, type RenewalInput, renewedExpiry } from "@/lib/billing";
import { type PlanPrices, planPrice } from "@/lib/plan-prices";
import { amountLabel, amountProblem, amountText, parseAmount } from "../billing-view";
import { recordRenewalAction } from "./actions";
import type { PlanRowView } from "./rows";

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
 * Recording a renewal payment for a monthly plan (P2-09, P2-10): 1–12 months, the new expiry previewed from the
 * later of today and the old one. One request id per dialog, so a retry or double submit records it once (CR-H1).
 */
export function RenewalDialog({
  plan,
  prices,
  today,
  onClose,
  onDone,
}: {
  plan: PlanRowView;
  prices: PlanPrices;
  today: string;
  onClose: () => void;
  onDone: (message: string) => void;
}): React.JSX.Element {
  const formId = useId();
  // One per dialog: a retry after a lost answer, or a double submit, records the renewal once (CR-H1).
  const [requestId] = useState(() => crypto.randomUUID());
  const [months, setMonths] = useState("1");
  const price = planPrice("monthly", plan.currency, prices);
  const [amount, setAmount] = useState(price === null ? "" : amountText(price));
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
    const amountPence = parseAmount(amount, plan.currency);
    if (amountPence === null) {
      setErrors({ amount: amountProblem(plan.currency, 19) });
      setTries((t) => t + 1);
      return;
    }
    setBusy(true);
    try {
      const res = await recordRenewalAction({
        shopId: plan.shopId,
        requestId,
        months: n,
        payment: {
          amountPence,
          shownCurrency: plan.currency,
          method,
          reference: reference.trim() || null,
          paidOn,
        },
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
    <ResponsiveDialog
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
            if (price !== null) setAmount(amountText(price * Number(e.target.value)));
            setErrors({});
          }}
          error={errors["months"]}
          errorKey={tries}
          hint={preview ? `New expiry: ${preview}.` : undefined}
          data-testid="renewal-months"
        />
        <TextField
          label={amountLabel("Amount paid", plan.currency)}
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
    </ResponsiveDialog>
  );
}
