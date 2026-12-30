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

/** The "Prices outside the UK" card, whole: every currency, each price a number or empty. */
export const PLAN_PRICES_INPUT = z
  .object({ SAR: pair("SAR"), INR: pair("INR"), PKR: pair("PKR") })
  .strict();
