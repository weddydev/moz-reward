import type { BadgeTone } from "@/components/ui/Badge";
import { AMOUNT_PENCE, addMonthsClamped, amountMax, type PlanType } from "@/lib/billing";
import type { TemplateId } from "@/lib/loyalty/programme";
import { CURRENCY_INFO, type Currency, stripSign } from "@/lib/money";
import { PLANS } from "@/lib/registration-fields";

/**
 * Client-safe view rules of the admin billing pages (P2-09): money and VAT typed by an admin, the activation
 * form's defaults and checklist, and a plan's standing on Plans & payments. Pure; the services and the database
 * hold the real rules (src/lib/billing.ts, migration 0053).
 */

/**
 * An amount typed by an admin → minor units of `currency`: "£1,299.99", "19", "SAR 1,250.5". Null for anything that
 * isn't a positive amount with at most 2 decimals within the currency's limit, another currency's sign included.
 */
export function parseAmount(text: string, currency: Currency): number | null {
  const v = stripSign(text, currency).replace(/,/g, "");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) return null;
  const [whole = "0", frac = ""] = v.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return minor >= AMOUNT_PENCE.min && minor <= amountMax(currency) ? minor : null;
}

/** "pounds", "Saudi riyals": what a refused amount is asked for in. */
export const amountUnit = (currency: Currency): string =>
  currency === "GBP" ? "pounds" : `${CURRENCY_INFO[currency].name}s`;

/** Minor units → "19.00" for an amount field; the currency stands in the field's label. */
export const amountText = (minor: number): string => (minor / 100).toFixed(2);

/** A payment field's label: "Amount paid (£)", "Amount paid (SAR)". */
export const amountLabel = (label: string, currency: Currency): string =>
  `${label} (${CURRENCY_INFO[currency].sign})`;

/** What an amount that can't be read is answered with; `example` is in pounds, said as its rough equal elsewhere. */
export const amountProblem = (currency: Currency, example: number): string =>
  `Enter the amount paid in ${amountUnit(currency)}, like ${(example * CURRENCY_INFO[currency].perPound).toFixed(2)}.`;

/** A plan's listed price in minor units: ours in pounds; null outside the UK, where the admin types what was paid. */
export const listedPrice = (plan: PlanType, currency: Currency): number | null =>
  currency === "GBP" ? PLANS[plan].pricePence : null;

/** "20", "20%", "5.5" → basis points (1–10,000); null otherwise. */
export function parseVatPercent(text: string): number | null {
  const v = text.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(v)) return null;
  const [whole = "0", frac = ""] = v.split(".");
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** Basis points → "20" or "5.5" for the rate field; "" when not set. */
export const vatPercentText = (bps: number | null): string =>
  bps === null ? "" : String(bps / 100);

export type ActivationDefaults = {
  plan: PlanType;
  startsOn: string;
  expiresOn: string;
  amount: string;
  paidOn: string;
};

/**
 * The activation form as it opens: the plan applied for, from today, a month for monthly, the plan's listed price in
 * the shop's currency (null: none is set, so the amount is left empty).
 */
export function activationDefaults(
  plan: PlanType,
  today: string,
  price: number | null,
): ActivationDefaults {
  return {
    plan,
    startsOn: today,
    expiresOn: plan === "monthly" ? addMonthsClamped(today, 1) : "",
    amount: price === null ? "" : amountText(price),
    paidOn: today,
  };
}

export type ChecklistItem = { key: string; label: string; done: boolean };

/**
 * Screen 20's checklist: what the activation still needs, ticked as the form fills in (the service checks each
 * again). Not stored: it is a guide for the admin, not a record.
 */
export function checklist(s: {
  settingsReady: boolean;
  currency: Currency;
  amount: string;
  paidOn: string;
  startsOn: string;
  expiresOn: string;
  plan: PlanType;
  tagUid: string;
}): ChecklistItem[] {
  return [
    { key: "invoice", label: "Invoice details set", done: s.settingsReady },
    {
      key: "payment",
      label: "Payment recorded",
      done: parseAmount(s.amount, s.currency) !== null && s.paidOn !== "",
    },
    {
      key: "plan",
      label: "Plan and dates set",
      done: s.startsOn !== "" && (s.plan === "lifetime" || s.expiresOn !== ""),
    },
    { key: "tag", label: "NFC tag ID entered", done: s.tagUid.trim() !== "" },
  ];
}

const dayNumber = (day: string): number => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** PRODUCT §15: expiring ≤ 14 days before the expiry, grace for 7 days after it. */
const EXPIRING_DAYS = 14;
const GRACE_DAYS = 7;

/**
 * A plan's standing for the Plans & payments list, from its expiry and today (UK days). Display only: P2-10 owns
 * the plan state machine (banners, restricted mode); this label follows the same day counts.
 */
export function planStanding(
  type: PlanType,
  expiresOn: string | null,
  shopStatus: string,
  today: string,
): { tone: BadgeTone; label: string } {
  if (shopStatus === "suspended") return { tone: "closed", label: "Suspended" };
  if (shopStatus === "closed") return { tone: "closed", label: "Closed" };
  if (type === "lifetime" || expiresOn === null) return { tone: "open", label: "Lifetime" };
  const left = dayNumber(expiresOn) - dayNumber(today);
  if (left > EXPIRING_DAYS) return { tone: "open", label: "Active" };
  if (left > 1) return { tone: "warning", label: `Expires in ${String(left)} days` };
  if (left === 1) return { tone: "warning", label: "Expires tomorrow" };
  if (left === 0) return { tone: "warning", label: "Expires today" };
  const graceLeft = GRACE_DAYS + left;
  if (graceLeft > 0)
    return { tone: "warning", label: `Grace period, ${String(graceLeft)} days left` };
  if (graceLeft === 0) return { tone: "warning", label: "Grace period, last day" };
  return { tone: "closed", label: "Lapsed" };
}

/** The loyalty template an activation suggests for the shop's category (the admin can pick another). */
export function templateFor(category: string): TemplateId {
  if (
    category === "restaurant" ||
    category === "takeaway" ||
    category === "pub" ||
    category === "bar"
  ) {
    return "restaurant";
  }
  if (
    category === "barber" ||
    category === "salon" ||
    category === "beauty-salon" ||
    category === "beauty"
  ) {
    return "beauty";
  }
  if (
    category === "retail" ||
    category === "grocer" ||
    category === "convenience" ||
    category === "other"
  ) {
    return "retail";
  }
  return "cafe";
}
