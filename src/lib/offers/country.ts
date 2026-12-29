import { type CountryCode, isCountryCode } from "@/lib/countries";

/**
 * IC-2: /offers shows one country at a time. Which one: `?country=` in the address, else the `moz-country` cookie, else
 * the country where the customer has most shops, else the UK. A code that is unknown, not exact or off is skipped. The
 * cookie holds a country code and nothing else; it is written only when someone taps a country, never from their shops.
 */
export const COUNTRY_COOKIE = "moz-country";
const MAX_AGE_SEC = 180 * 24 * 60 * 60;

/** One current membership of the customer: the shop's country, and when they joined. */
export type OwnCountry = { country: string; joinedAt: Date };

const known = (v: unknown, on: readonly CountryCode[]): CountryCode | null =>
  isCountryCode(v) && on.includes(v) ? v : null;

/** The country with most of these shops; a tie goes to the one joined last. */
export function homeCountry(
  own: readonly OwnCountry[],
  on: readonly CountryCode[],
): CountryCode | null {
  const tally = new Map<CountryCode, { shops: number; last: number }>();
  for (const { country, joinedAt } of own) {
    const code = known(country, on);
    if (!code) continue;
    const t = tally.get(code) ?? { shops: 0, last: 0 };
    tally.set(code, { shops: t.shops + 1, last: Math.max(t.last, joinedAt.getTime()) });
  }
  const [first] = [...tally].sort(([, a], [, b]) => b.shops - a.shops || b.last - a.last);
  return first?.[0] ?? null;
}

/** `own` is asked only when the address and the cookie leave it open and more than one country is on. */
export async function offersCountry({
  address,
  cookie,
  on,
  own,
}: {
  address: string | string[] | undefined;
  cookie: string | undefined;
  on: readonly CountryCode[];
  own: () => Promise<readonly OwnCountry[]>;
}): Promise<CountryCode> {
  if (on.length < 2) return "GB";
  return known(address, on) ?? known(cookie, on) ?? homeCountry(await own(), on) ?? "GB";
}

/** For `document.cookie`, on a tap. No Domain: this host only. */
export const countryCookie = (code: CountryCode, secure: boolean): string =>
  [
    `${COUNTRY_COOKIE}=${code}`,
    "Path=/",
    `Max-Age=${String(MAX_AGE_SEC)}`,
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
