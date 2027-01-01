/** What the "Prices outside the UK" card sends (IC-5). Apart from plan-prices.ts, so `/join` never loads zod. */
import { z } from "zod";
import { AMOUNT_PENCE, amountMax } from "./billing";
import { formatMoneyShort } from "./money";
import type { PriceCurrency } from "./plan-prices";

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

const all = { SAR: pair("SAR"), INR: pair("INR"), PKR: pair("PKR") };
/** A price as the card was shown it, only compared with the saved one. */
const shown = z
  .object({ monthly: z.number().int().nullable(), lifetime: z.number().int().nullable() })
  .strict();

/**
 * The "Prices outside the UK" card, whole: every currency, each price a number or empty, and `expected`, the prices
 * the form was loaded with: a stale card must not put old prices back.
 */
export const PLAN_PRICES_INPUT = z
  .object({ ...all, expected: z.object({ SAR: shown, INR: shown, PKR: shown }).strict() })
  .strict();
