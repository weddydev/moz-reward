"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { amountMax, type PlanType } from "@/lib/billing";
import { COUNTRIES, countryOfCurrency } from "@/lib/countries";
import { CURRENCY_INFO, formatMoneyShort } from "@/lib/money";
import { type PlanPrices, PRICE_CURRENCIES, type PriceCurrency } from "@/lib/plan-prices";
import { PLAN_CHOICES, PLANS } from "@/lib/registration-fields";
import { useHydrated } from "@/lib/use-hydrated";
import { amountText, parseAmount } from "../billing-view";
import { savePlanPricesAction } from "./actions";

/** One field per currency and plan; its key is also how the server names it in a refusal ("SAR.monthly"). */
type Field = { key: string; currency: PriceCurrency; plan: PlanType; label: string };

const FIELDS: readonly Field[] = PRICE_CURRENCIES.flatMap((currency) => {
  const country = COUNTRIES[countryOfCurrency(currency)].name;
  return PLAN_CHOICES.map((plan) => ({
    key: `${currency}.${plan}`,
    currency,
    plan,
    label: `${country}, ${PLANS[plan].label.toLowerCase()}`,
  }));
});

const textsOf = (prices: PlanPrices): Record<string, string> =>
  Object.fromEntries(
    FIELDS.map(({ key, currency, plan }) => {
      const minor = prices[currency][plan];
      return [key, minor === null ? "" : amountText(minor)];
    }),
  );

const problem = (currency: PriceCurrency): string =>
  `Enter a price up to ${formatMoneyShort(amountMax(currency), currency)}, like ${amountText(
    PLANS.monthly.pricePence * CURRENCY_INFO[currency].perPound,
  )}, or leave it empty.`;

/**
 * The plan prices outside the UK (IC-5, docs/plans/countries.md release 2, step F): what `/join` shows and what the
 * activation and renewal forms start from; an invoice always carries the amount recorded as paid. The admin owner
 * edits them, finance reads them, every change is audited.
 */
export function PlanPricesCard({
  prices,
  canEdit,
}: {
  prices: PlanPrices;
  canEdit: boolean;
}): React.JSX.Element {
  return (
    <SettingsCard
      title="Prices outside the UK"
      description="Shown to shops that apply from these countries. Without a price, the form says it is agreed with them before they pay."
      testId="plan-prices"
    >
      {canEdit ? <PricesForm initial={prices} /> : <PricesRead prices={prices} />}
    </SettingsCard>
  );
}

function PricesRead({ prices }: { prices: PlanPrices }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="plan-prices-read">
      {FIELDS.map(({ key, currency, plan, label }) => {
        const minor = prices[currency][plan];
        return (
          <div key={key} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-small text-ink-2">{label}</dt>
            <dd className="text-body tabular-nums">
              {minor === null ? "Not set" : formatMoneyShort(minor, currency)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function PricesForm({ initial }: { initial: PlanPrices }): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [texts, setTexts] = useState(() => textsOf(initial));
  /** The prices this form was loaded with, or its last save: the server refuses a save over anyone else's change. */
  const [base, setBase] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);

  const refuse = (fields: Record<string, string | undefined>, message: string | null): void => {
    setErrors(fields);
    setFormError(message);
    setTries((n) => n + 1);
  };

  async function save(): Promise<void> {
    const bad: Record<string, string> = {};
    const read = (currency: PriceCurrency, plan: PlanType): number | null => {
      const key = `${currency}.${plan}`;
      const text = (texts[key] ?? "").trim();
      if (text === "") return null;
      const minor = parseAmount(text, currency);
      if (minor === null) bad[key] = problem(currency);
      return minor;
    };
    const pair = (c: PriceCurrency) => ({
      monthly: read(c, "monthly"),
      lifetime: read(c, "lifetime"),
    });
    const next: PlanPrices = { SAR: pair("SAR"), INR: pair("INR"), PKR: pair("PKR") };
    if (Object.keys(bad).length > 0) {
      refuse(bad, null);
      return;
    }
    setBusy(true);
    try {
      const res = await savePlanPricesAction({ ...next, expected: base });
      if (!res.ok) {
        const known = Object.entries(res.error.fieldErrors ?? {}).filter(([k]) => k in texts);
        refuse(
          Object.fromEntries(known.map(([k, v]) => [k, v[0]])),
          known.length > 0 ? null : res.error.message,
        );
        return;
      }
      setErrors({});
      setFormError(null);
      setTexts(textsOf(next));
      setBase(next);
      toast("Prices saved.", "success");
      router.refresh();
    } catch {
      // Offline or a server error (CR-M1): the form keeps its values for a retry.
      refuse({}, networkErrorMessage());
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      data-testid="plan-prices-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      {/* Disabled until hydrated (KI-137): text typed into the server HTML would be wiped by hydration. */}
      <fieldset
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        className="contents"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {FIELDS.map(({ key, currency, plan, label }) => (
            <TextField
              key={key}
              label={`${label} (${CURRENCY_INFO[currency].sign})`}
              inputMode="decimal"
              autoComplete="off"
              value={texts[key] ?? ""}
              onChange={(e) => {
                const { value } = e.target;
                setTexts((t) => ({ ...t, [key]: value }));
                setErrors((x) => ({ ...x, [key]: undefined }));
              }}
              error={errors[key]}
              errorKey={tries}
              data-testid={`plan-price-${currency}-${plan}`}
            />
          ))}
        </div>
        {formError ? (
          <p role="alert" className="text-small text-danger">
            {formError}
          </p>
        ) : null}
        <div>
          <Button type="submit" size={46} loading={busy} data-testid="plan-prices-save">
            Save prices
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
