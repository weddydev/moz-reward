"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { callAction } from "@/features/offers/call-action";
import { amountLabel, amountProblem, parseAmount } from "../billing-view";
import { recordFeaturedPaymentAction } from "./actions";
import { METHOD_LABELS, type PaymentMethod, type SlotRowView } from "./rows";

const METHODS = (Object.keys(METHOD_LABELS) as PaymentMethod[]).map((value) => ({
  value,
  label: METHOD_LABELS[value],
}));

const FIELD_OF: Readonly<Record<string, string>> = {
  "payment.amountPence": "amount",
  "payment.method": "method",
  "payment.reference": "reference",
  "payment.paidOn": "paidOn",
  paidOn: "paidOn",
};

/**
 * Recording a Featured slot's payment by hand (P3-13, like a plan's; DECISIONS 5 Dec "P3-13"): amount in the
 * shop's currency, method, optional reference, the day it was paid (not in the future). Recorded once; no invoice.
 */
export function PaymentDialog({
  slot,
  today,
  onClose,
  onDone,
}: {
  slot: SlotRowView;
  /** The UK day, `YYYY-MM-DD`. */
  today: string;
  onClose: () => void;
  onDone: (message: string) => void;
}): React.JSX.Element {
  const formId = useId();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("bank_transfer");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);

  async function save(): Promise<void> {
    setFormError(null);
    const amountPence = parseAmount(amount, slot.currency);
    if (amountPence === null) {
      setErrors({ amount: amountProblem(slot.currency, 120) });
      setTries((t) => t + 1);
      return;
    }
    setBusy(true);
    const res = await callAction(() =>
      recordFeaturedPaymentAction({
        slotId: slot.id,
        payment: {
          amountPence,
          shownCurrency: slot.currency,
          method,
          reference: reference.trim() || null,
          paidOn,
        },
      }),
    );
    setBusy(false);
    if (res.ok) {
      onDone(`Payment recorded for ${slot.shop}'s slot.`);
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
  }

  return (
    <ResponsiveDialog
      open
      onClose={onClose}
      title={`Record the payment for ${slot.shop}`}
      description={`Slot ${slot.when}. A payment is recorded once.`}
      footer={
        <Button block type="submit" form={formId} loading={busy} data-testid="featured-pay-save">
          Record payment
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        noValidate
        data-testid="featured-pay-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <TextField
          label={amountLabel("Amount paid", slot.currency)}
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setErrors({});
          }}
          error={errors["amount"]}
          errorKey={tries}
          data-testid="featured-pay-amount"
        />
        <Select
          label="Payment method"
          options={METHODS}
          value={method}
          onChange={(e) => {
            setMethod(e.target.value as PaymentMethod);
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
          data-testid="featured-pay-reference"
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
          data-testid="featured-pay-paid-on"
        />
        {formError ? (
          <p role="alert" className="text-small text-danger" data-testid="featured-pay-error">
            {formError}
          </p>
        ) : null}
      </form>
    </ResponsiveDialog>
  );
}
