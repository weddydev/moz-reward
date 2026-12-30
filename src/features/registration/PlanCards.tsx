"use client";

import { CalendarDays, Infinity as InfinityIcon } from "lucide-react";
import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { type Currency, formatMoneyShort } from "@/lib/money";
import { type PlanPrices, planPrice } from "@/lib/plan-prices";
import { PLAN_CHOICES, PLANS } from "@/lib/registration-fields";

const PLAN_ICON = { monthly: CalendarDays, lifetime: InfinityIcon } as const;

/**
 * The plan choice on `/join` (DESIGN §15 screen 14 "plan cards"): two cards over native radios, so keyboard, screen
 * readers and form semantics come from the platform. Placed Molten cards (`.m-placed.m-choice`, molten.css): the
 * chosen one takes the ivory fill and gold ring, keyboard focus draws the app's focus ring on the card (DR-M3); the
 * radio dot fades and settles from 95% on `--dur-tap` (quiet tier; under reduced motion the `.rm` rule makes it a .12s fade). Prices are display only:
 * ours in pounds, the admin's saved one abroad, or that it is agreed before paying (`planPrice`, IC-5).
 *
 * WebKit leaves `:focus-visible` false on the radio an arrow key moved to (P2-B close QA minor 3), so the group also
 * tracks its own input modality: a key pressed inside it sets `data-keyed` and the focused card draws the same ring
 * (`--focus`, 2px, offset 3px, as molten.css's `:has(:focus-visible)` rule); a pointer press clears it.
 */
export function PlanCards({
  error,
  errorId,
  currency,
  prices,
}: {
  error?: string | undefined;
  errorId: string;
  /** The currency of the country applied from. */
  currency: Currency;
  prices: PlanPrices;
}): React.JSX.Element {
  const [keyed, setKeyed] = useState(false);
  return (
    <fieldset
      className="flex flex-col gap-3"
      aria-describedby={error ? errorId : undefined}
      data-testid="join-plans"
      data-keyed={keyed ? "" : undefined}
      onKeyDown={() => {
        setKeyed(true);
      }}
      onPointerDown={() => {
        setKeyed(false);
      }}
    >
      <legend className="text-h3 mb-3">
        Choose a plan{" "}
        <span aria-hidden="true" className="text-gold-deep">
          *
        </span>
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {PLAN_CHOICES.map((plan) => {
          const p = PLANS[plan];
          const price = planPrice(plan, currency, prices);
          return (
            <label
              key={plan}
              className="group m-placed m-choice flex cursor-pointer items-start gap-3 rounded-2xl p-4 in-data-keyed:has-focus:outline-2 in-data-keyed:has-focus:outline-offset-3 in-data-keyed:has-focus:outline-(--focus) in-data-keyed:has-focus:outline-solid"
              data-testid={`join-plan-${plan}`}
            >
              <input
                type="radio"
                name="plan"
                value={plan}
                defaultChecked={plan === "monthly"}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="border-ink-3 peer-checked:border-gold-deep mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2 transition-colors"
              >
                <span className="bg-gold-deep duration-tap size-2.5 scale-95 rounded-full opacity-0 transition-[scale,opacity] group-has-[:checked]:scale-100 group-has-[:checked]:opacity-100" />
              </span>
              <Icon icon={PLAN_ICON[plan]} size={24} className="text-gold-deep mt-0.5 shrink-0" />
              <span className="flex min-w-0 flex-col">
                <span className="text-h3">{p.label}</span>
                {price === null ? (
                  <span className="text-body font-semibold">
                    Price agreed with you before you pay
                  </span>
                ) : (
                  <span className="text-body font-semibold tabular-nums">
                    {formatMoneyShort(price, currency)}{" "}
                    <span className="text-ink-2 text-small font-normal">{p.per}</span>
                  </span>
                )}
                <span className="text-small text-ink-2">{p.note}</span>
              </span>
            </label>
          );
        })}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
