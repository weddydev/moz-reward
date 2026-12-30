import type { BadgeTone } from "@/components/ui/Badge";
import { fromLondonFields, londonFields } from "@/features/offers/editor-model";
import { formatDay } from "@/lib/billing";
import { COUNTRIES, COUNTRY_CODES, type CountryCode } from "@/lib/countries";
import { type SlotPhase, slotPhase } from "@/lib/featured-slots";
import { formatDateTime } from "@/lib/format-date";
import { type Currency, currencyOf, formatMoney } from "@/lib/money";
import { addLondonDays } from "@/lib/time";

/**
 * The admin Featured page's view of a slot (P3-13, PRODUCT §10, §16): pure and client-safe, so the page, its dialogs
 * and the unit tests agree on what each slot may still do. The service and the database repeat every rule.
 */

export type PaymentMethod = "bank_transfer" | "card" | "cash" | "other";

export const METHOD_LABELS: Readonly<Record<PaymentMethod, string>> = {
  bank_transfer: "Bank transfer",
  card: "Card",
  cash: "Cash",
  other: "Other",
};

/** What the page reads of a slot (the repo's row, minus what the view doesn't need). */
export type SlotSource = {
  id: string;
  shopName: string;
  shopCode: string;
  country: CountryCode;
  startsAt: Date;
  endsAt: Date;
  cancelledAt: Date | null;
  amountPence: number | null;
  /** The recorded payment's currency; null = pounds. */
  paymentCurrency: Currency | null;
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  paidOn: string | null;
};

/** What the page (server) hands the board (client). Instants travel as ISO text. */
export type SlotRowView = {
  id: string;
  shop: string;
  code: string;
  /** The shop's country in words, or null in the UK. */
  country: string | null;
  /** The currency its payment is recorded in: the shop's. */
  currency: Currency;
  startsAt: string;
  endsAt: string;
  /** "7 Dec 2026, 09:00 to 13 Dec 2026, 10:00" (UK time). */
  when: string;
  phase: SlotPhase;
  phaseLabel: string;
  tone: BadgeTone;
  /** "£120.00 · Bank transfer · 5 Dec 2026 · INV-77", or null while unpaid. */
  payment: string | null;
  canMove: boolean;
  canCancel: boolean;
  canPay: boolean;
};

const PHASE: Readonly<Record<SlotPhase, { label: string; tone: BadgeTone }>> = {
  running: { label: "Running", tone: "open" },
  upcoming: { label: "Upcoming", tone: "neutral" },
  ended: { label: "Ended", tone: "closed" },
  cancelled: { label: "Cancelled", tone: "warning" },
};

export function slotRowView(s: SlotSource, now: Date): SlotRowView {
  const phase = slotPhase(s, now);
  const live = phase === "running" || phase === "upcoming";
  return {
    id: s.id,
    shop: s.shopName,
    code: s.shopCode,
    country: s.country === "GB" ? null : COUNTRIES[s.country].name,
    currency: currencyOf(s.country),
    startsAt: s.startsAt.toISOString(),
    endsAt: s.endsAt.toISOString(),
    when: `${formatDateTime(s.startsAt)} to ${formatDateTime(s.endsAt)}`,
    phase,
    phaseLabel: PHASE[phase].label,
    tone: PHASE[phase].tone,
    payment:
      s.amountPence !== null && s.paymentMethod !== null && s.paidOn !== null
        ? [
            formatMoney(s.amountPence, s.paymentCurrency ?? "GBP"),
            METHOD_LABELS[s.paymentMethod],
            formatDay(s.paidOn),
            ...(s.paymentReference ? [s.paymentReference] : []),
          ].join(" · ")
        : null,
    canMove: live,
    canCancel: live,
    canPay: phase !== "cancelled" && s.amountPence === null,
  };
}

/** How many of a country's 3 places are taken. */
export type CountryPlaces = { country: CountryCode; taken: number };

/**
 * Places taken at `now` (running, not cancelled) per country (IC-2: each has its own 3): the UK always, another one
 * while it has a running or upcoming slot.
 */
export function takenNow(slots: readonly SlotSource[], now: Date): CountryPlaces[] {
  return COUNTRY_CODES.flatMap((country) => {
    const phases = slots.filter((s) => s.country === country).map((s) => slotPhase(s, now));
    const taken = phases.filter((p) => p === "running").length;
    return country === "GB" || taken > 0 || phases.includes("upcoming") ? [{ country, taken }] : [];
  });
}

/** The form's four UK fields. */
export type SlotFields = { startDate: string; startTime: string; endDate: string; endTime: string };

export function slotFields(s: { startsAt: Date; endsAt: Date }): SlotFields {
  const start = londonFields(s.startsAt);
  const end = londonFields(s.endsAt);
  return { startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time };
}

/** A new booking: from this UK minute, for a week (same wall time across a clock change). */
export function bookingDefaults(now: Date): SlotFields {
  const start = londonFields(now);
  const startsAt = fromLondonFields(start.date, start.time) ?? now;
  return slotFields({ startsAt, endsAt: addLondonDays(startsAt, 7) });
}

export type FieldsWindow =
  | { ok: true; startsAt: string; endsAt: string }
  | { ok: false; field: "startsAt" | "endsAt"; message: string };

/** The instants the fields name; the rules on them (past, length, room) are the server's. */
export function windowFromFields(f: SlotFields): FieldsWindow {
  const startsAt = fromLondonFields(f.startDate, f.startTime);
  if (!startsAt) return { ok: false, field: "startsAt", message: "Choose a start date and time." };
  const endsAt = fromLondonFields(f.endDate, f.endTime);
  if (!endsAt) return { ok: false, field: "endsAt", message: "Choose an end date and time." };
  return { ok: true, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
}
