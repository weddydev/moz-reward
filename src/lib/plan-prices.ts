/**
 * The plan prices outside the UK (IC-5, docs/plans/countries.md release 2, step F), saved in `plan_prices` (0166) and
 * edited by the admin owner on Plans & payments. The UK's stay in code (`PLANS`, registration-fields.ts). An empty
 * price is null: `/join` then says that it is agreed before paying, and the admin's forms start with no amount.
 * Nothing is ever worked out from pounds. Client-safe and without zod: `/join` loads it (plan-prices-input.ts
 * has the schema).
 */
import { CURRENCIES, type Currency } from "./money";
import { PLANS } from "./registration-fields";
import type { PlanType } from "./billing";

export type PriceCurrency = Exclude<Currency, "GBP">;
export const PRICE_CURRENCIES = CURRENCIES.filter((c): c is PriceCurrency => c !== "GBP");

/** Minor units per plan; null = no price is set. */
export type PlanPrice = Readonly<Record<PlanType, number | null>>;
export type PlanPrices = Readonly<Record<PriceCurrency, PlanPrice>>;

const EMPTY: PlanPrice = { monthly: null, lifetime: null };
export const NO_PLAN_PRICES: PlanPrices = { SAR: EMPTY, INR: EMPTY, PKR: EMPTY };

const samePrice = (a: PlanPrice, b: PlanPrice): boolean =>
  a.monthly === b.monthly && a.lifetime === b.lifetime;

/** The currencies whose prices differ. */
export const changedPrices = (a: PlanPrices, b: PlanPrices): PriceCurrency[] =>
  PRICE_CURRENCIES.filter((c) => !samePrice(a[c], b[c]));

/** What a plan costs in a currency, in minor units: ours in pounds, the saved one elsewhere, null when none is set. */
export const planPrice = (plan: PlanType, currency: Currency, prices: PlanPrices): number | null =>
  currency === "GBP" ? PLANS[plan].pricePence : prices[currency][plan];
