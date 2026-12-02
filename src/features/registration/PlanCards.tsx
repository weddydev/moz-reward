"use client";

import { CalendarDays, Infinity as InfinityIcon } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { cx } from "@/lib/cx";
import { formatPence } from "@/lib/money";
import { PLAN_CHOICES, PLANS, type PlanChoice } from "@/lib/registration-fields";

const PLAN_ICON = { monthly: CalendarDays, lifetime: InfinityIcon } as const;

/**
 * The plan choice on `/join` (DESIGN §15 screen 14 "plan cards"): two cards over native radios, so keyboard, screen
 * readers and form semantics come from the platform. The chosen card takes the ivory fill and gold edge (quiet
 * tier: colour only, 200 ms); focus shows on the card. Prices are display only (src/lib/registration-fields.ts).
 */
export function PlanCards({
  value,
  onChange,
  error,
  errorId,
}: {
  value: PlanChoice;
  onChange: (plan: PlanChoice) => void;
  error?: string | undefined;
  errorId: string;
}): React.JSX.Element {
  return (
    <fieldset
      className="flex flex-col gap-3"
      aria-describedby={error ? errorId : undefined}
      data-testid="join-plans"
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
          return (
            <label
              key={plan}
              className={cx(
                "border-line bg-surface relative flex cursor-pointer items-start gap-3 rounded-2xl border p-4",
                "transition-[background-color,border-color,box-shadow] duration-200",
                "has-[:checked]:border-gold has-[:checked]:bg-ivory has-[:checked]:shadow-[0_0_0_1px_var(--color-gold)]",
                "has-[:focus-visible]:outline-gold-deep has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2",
              )}
              data-testid={`join-plan-${plan}`}
            >
              <input
                type="radio"
                name="plan"
                value={plan}
                checked={value === plan}
                onChange={() => {
                  onChange(plan);
                }}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="border-ink-3 peer-checked:border-gold-deep mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2 transition-colors duration-200"
              >
                <span
                  className={cx(
                    "bg-gold-deep size-2.5 rounded-full transition-transform duration-200 motion-reduce:transition-none",
                    value === plan ? "scale-100" : "scale-0",
                  )}
                />
              </span>
              <Icon icon={PLAN_ICON[plan]} size={24} className="text-gold-deep mt-0.5 shrink-0" />
              <span className="flex min-w-0 flex-col">
                <span className="text-h3">{p.label}</span>
                <span className="text-body font-semibold tabular-nums">
                  {formatPence(p.pricePence).replace(/\.00$/, "")}{" "}
                  <span className="text-ink-2 text-small font-normal">{p.per}</span>
                </span>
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
