"use client";

import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import type { ActivationInput, PlanType } from "@/lib/billing";
import { TEMPLATE_IDS, TEMPLATES, type TemplateId } from "@/lib/loyalty/programme";
import type { Currency } from "@/lib/money";
import { type PlanPrices, planPrice } from "@/lib/plan-prices";
import { TAX_NUMBER_HINT, TAX_NUMBER_LABEL } from "@/lib/tax-number";
import { activationDefaults, amountLabel } from "../billing-view";

export type Method = ActivationInput["payment"]["method"];

const METHODS: ReadonlyArray<{ value: Method; label: string }> = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "card", label: "Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

/** What the activation form holds, as typed. */
export type ActivationValues = {
  plan: PlanType;
  startsOn: string;
  expiresOn: string;
  amount: string;
  method: Method;
  reference: string;
  paidOn: string;
  template: TemplateId;
  tagUid: string;
  /** Asked outside the UK only (IC-5). */
  taxNumber: string;
};

/**
 * Screen 20's activation fields (P2-09): plan, dates, payment, loyalty template and NFC tag. Each change names
 * the field it belongs to, so the panel clears that field's refusal. Switching plan resets the amount to the
 * plan's price and keeps a typed expiry for monthly (lifetime has none).
 */
export function ActivationFields({
  values: v,
  currency,
  prices,
  today,
  errors,
  tries,
  onChange,
}: {
  values: ActivationValues;
  /** The shop's currency: the payment is recorded in it. */
  currency: Currency;
  prices: PlanPrices;
  today: string;
  errors: Record<string, string | undefined>;
  tries: number;
  onChange: (patch: Partial<ActivationValues>, field: string) => void;
}): React.JSX.Element {
  return (
    <>
      <SegmentedControl
        label="Plan"
        options={[
          { value: "monthly", label: "Monthly" },
          { value: "lifetime", label: "Lifetime" },
        ]}
        value={v.plan}
        onChange={(plan) => {
          const d = activationDefaults(plan, today, planPrice(plan, currency, prices));
          onChange(
            {
              plan,
              expiresOn: plan === "monthly" ? v.expiresOn || d.expiresOn : "",
              amount: d.amount,
            },
            "plan",
          );
        }}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label="Start date"
          type="date"
          value={v.startsOn}
          onChange={(e) => {
            onChange({ startsOn: e.target.value }, "startsOn");
          }}
          error={errors["startsOn"]}
          errorKey={tries}
          data-testid="activation-starts"
        />
        {v.plan === "monthly" ? (
          <TextField
            label="Expiry date"
            type="date"
            value={v.expiresOn}
            onChange={(e) => {
              onChange({ expiresOn: e.target.value }, "expiresOn");
            }}
            error={errors["expiresOn"]}
            errorKey={tries}
            data-testid="activation-expires"
          />
        ) : (
          <p className="text-small text-ink-2 self-end pb-3">A lifetime plan has no expiry.</p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label={amountLabel("Amount paid", currency)}
          inputMode="decimal"
          autoComplete="off"
          value={v.amount}
          onChange={(e) => {
            onChange({ amount: e.target.value }, "amount");
          }}
          error={errors["amount"]}
          errorKey={tries}
          data-testid="activation-amount"
        />
        <Select
          label="Payment method"
          options={METHODS}
          value={v.method}
          onChange={(e) => {
            onChange({ method: e.target.value as Method }, "method");
          }}
          error={errors["method"]}
          errorKey={tries}
          data-testid="activation-method"
        />
        <TextField
          label="Payment reference (optional)"
          autoComplete="off"
          maxLength={80}
          value={v.reference}
          onChange={(e) => {
            onChange({ reference: e.target.value }, "reference");
          }}
          error={errors["reference"]}
          errorKey={tries}
          data-testid="activation-reference"
        />
        <TextField
          label="Paid on"
          type="date"
          max={today}
          value={v.paidOn}
          onChange={(e) => {
            onChange({ paidOn: e.target.value }, "paidOn");
          }}
          error={errors["paidOn"]}
          errorKey={tries}
          data-testid="activation-paid-on"
        />
        {currency === "GBP" ? null : (
          <TextField
            label={TAX_NUMBER_LABEL}
            hint={TAX_NUMBER_HINT}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={60}
            value={v.taxNumber}
            onChange={(e) => {
              onChange({ taxNumber: e.target.value }, "taxNumber");
            }}
            error={errors["taxNumber"]}
            errorKey={tries}
            data-testid="activation-tax-number"
          />
        )}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Select
          label="Loyalty template"
          options={TEMPLATE_IDS.map((id) => ({ value: id, label: TEMPLATES[id].name }))}
          value={v.template}
          onChange={(e) => {
            onChange({ template: e.target.value as TemplateId }, "template");
          }}
          error={errors["template"]}
          errorKey={tries}
          data-testid="activation-template"
        />
        <TextField
          label="NFC tag ID"
          hint="The ID printed on the tag, like 04A1B2C3D4E5F6."
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={64}
          value={v.tagUid}
          onChange={(e) => {
            onChange({ tagUid: e.target.value }, "tagUid");
          }}
          error={errors["tagUid"]}
          errorKey={tries}
          data-testid="activation-tag"
        />
      </div>
    </>
  );
}
