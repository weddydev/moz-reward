import { countryName } from "@/lib/countries";
import { type HoursRow, openStatus, type OpenStatus } from "@/lib/open-status";
import { isShopCategory, SHOP_CATEGORIES } from "@/lib/shop-categories";
import { shopDate } from "@/lib/time";

/**
 * Pure view helpers for the shop landing page (P1-02, DESIGN §14 copy: UK English, 24h times, `7 Nov 2026`).
 */
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/**
 * The Directions and Call row (W6): equal widths, side by side from two 8.5rem columns (the shop page at 320),
 * otherwise one under the other. The buttons take `px-3!`: "Directions" with its icon needs the room.
 */
export const CONTACT_BUTTONS_CLASS =
  "grid max-w-sm grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-2";

/** "24:00" and "00:00" as a closing time read as midnight. */
const time = (t: string, closing = false): string =>
  closing && (t === "24:00" || t === "00:00") ? "midnight" : t;

/** Status line next to the shop name. `today` is the shop's calendar date (YYYY-MM-DD). */
export function statusLabel(
  status: OpenStatus,
  today: string,
): { tone: "open" | "closed"; text: string } {
  switch (status.state) {
    case "open":
      return { tone: "open", text: `Open · closes ${time(status.closesAt, true)}` };
    case "closes_soon":
      return { tone: "open", text: `Closes soon · ${time(status.closesAt, true)}` };
    case "opens_at": {
      if (status.date === today)
        return { tone: "closed", text: `Closed · opens ${status.opensAt}` };
      const weekday = WEEKDAYS[(new Date(`${status.date}T12:00:00Z`).getUTCDay() + 6) % 7];
      return { tone: "closed", text: `Closed · opens ${weekday ?? ""} ${status.opensAt}` };
    }
    case "closed":
      return { tone: "closed", text: "Closed" };
  }
}

/**
 * The status line for a shop's page, or null when it has set no opening hours at all: unknown hours aren't "Closed"
 * (P3-D close QA Q8: "Closed" beside "Happy hour now"). `now` gives the date for "opens today", on
 * the shop's own clock (its `country`, DI-03).
 */
export function knownStatusLabel(
  shop: Parameters<typeof openStatus>[0],
  now: Date,
  country?: string,
): ReturnType<typeof statusLabel> | null {
  return shop.hours.length === 0
    ? null
    : statusLabel(openStatus(shop, now, country), shopDate(now, country));
}

/** Monday-first opening times for the details card; days without hours read "Closed". */
export function weekRows(hours: readonly HoursRow[]): { day: string; times: string }[] {
  return WEEKDAY_NAMES.map((day, i) => {
    const windows = hours
      .filter((h) => h.weekday === i + 1)
      .sort((a, b) => a.opens.localeCompare(b.opens))
      .map((h) => `${h.opens}–${time(h.closes, true)}`);
    return { day, times: windows.length ? windows.join(", ") : "Closed" };
  });
}

/** Display label for a stored category key ("cafe" → "Café"); unknown keys are tidied ("nail-bar" → "Nail bar"). */
export function categoryLabel(key: string): string {
  const lower = key.toLowerCase();
  if (isShopCategory(lower)) return SHOP_CATEGORIES[lower];
  const words = key.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** "Café · Shoreditch", or just the category. */
export const areaLine = (category: string, town: string | null): string => {
  const label = categoryLabel(category);
  return town ? `${label} · ${town}` : label;
};

/** One-line postal address from the parts that are set. */
/** DI-01: a shop's address parts, with its country's name last when it isn't in the UK. */
export function shopAddressParts(shop: {
  addressLine1: string | null;
  addressLine2: string | null;
  town: string | null;
  postcode: string | null;
  country?: string;
}): (string | null)[] {
  const parts = [shop.addressLine1, shop.addressLine2, shop.town, shop.postcode];
  return shop.country && shop.country !== "GB" ? [...parts, countryName(shop.country)] : parts;
}

export function addressLine(parts: (string | null)[]): string | null {
  const set = parts.map((p) => p?.trim()).filter((p): p is string => Boolean(p));
  return set.length ? set.join(", ") : null;
}
