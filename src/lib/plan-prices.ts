/**
 * The plan prices outside the UK (IC-5, docs/plans/countries.md release 2, step F), saved in `plan_prices` (0166) and
 * edited by the admin owner on Plans & payments. The UK's stay in code (`PLANS`, registration-fields.ts). An empty
 * price is null: `/join` then says that it is agreed before paying, and the admin's forms start with no amount.
 * Nothing is ever worked out from pounds. Client-safe.
 */
import { z } from "zod";
import { AMOUNT_PENCE, amountMax, type PlanType } from "./billing";
import { CURRENCIES, type Currency, formatMoneyShort } from "./money";
import { PLANS } from "./registration-fields";

export type PriceCurrency = Exclude<Currency, "GBP">;
export const PRICE_CURRENCIES = CURRENCIES.filter((c): c is PriceCurrency => c !== "GBP");

/** Minor units per plan; null = no price is set. */
export type PlanPrice = Readonly<Record<PlanType, number | null>>;
export type PlanPrices = Readonly<Record<PriceCurrency, PlanPrice>>;

const EMPTY: PlanPrice = { monthly: null, lifetime: null };
export const NO_PLAN_PRICES: PlanPrices = { SAR: EMPTY, INR: EMPTY, PKR: EMPTY };

/** What a plan costs in a currency, in minor units: ours in pounds, the saved one elsewhere, null when none is set. */
export const planPrice = (plan: PlanType, currency: Currency, prices: PlanPrices): number | null =>
  currency === "GBP" ? PLANS[plan].pricePence : prices[currency][plan];

const price = (currency: PriceCurrency) =>
  z
    .number()
    .int()
    .min(AMOUNT_PENCE.min, "Enter a price above zero, or leave it empty.")
    .max(
      amountMax(currency),
      `Enter a price up to ${formatMoneyShort(amountMax(currency), currency)}.`,
    )
    .nullable();
const pair = (currency: PriceCurrency) =>
  z.object({ monthly: price(currency), lifetime: price(currency) }).strict();

/** The "Prices outside the UK" card, whole: every currency, each price a number or empty. */
export const PLAN_PRICES_INPUT = z
  .object({ SAR: pair("SAR"), INR: pair("INR"), PKR: pair("PKR") })
  .strict();
