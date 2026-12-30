/**
 * Money for customer and dashboard copy (CLAUDE.md §5: UK English). Every amount is stored in minor units (pence,
 * halalas, paise, paisa: all four currencies have 100) and carries no currency of its own: the shop's row (its
 * country) or the listing's `currency` column says which one it is. DI-03: SAR, INR and PKR exist for the
 * international demo only. Nothing is ever converted. Client-safe and dependency-free.
 */
export const CURRENCIES = ["GBP", "SAR", "INR", "PKR"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Exact match only: "gbp" or "USD" are not codes. */
export const isCurrency = (v: unknown): v is Currency =>
  typeof v === "string" && (CURRENCIES as readonly string[]).includes(v);

/** The currency each shop country trades in (src/lib/countries.ts names the rest of a country). */
export const COUNTRY_CURRENCIES = { GB: "GBP", SA: "SAR", IN: "INR", PK: "PKR" } as const;

/** The currency of a shop's country; anything that isn't one of ours reads as the UK, as every date helper does. */
export const currencyOf = (country?: string): Currency =>
  country !== undefined && Object.hasOwn(COUNTRY_CURRENCIES, country)
    ? COUNTRY_CURRENCIES[country as keyof typeof COUNTRY_CURRENCIES]
    : "GBP";

type Info = {
  name: string;
  /** What a field's label shows in brackets: "Price (£)", "Amount spent (SAR)". */
  sign: string;
  /** Written before the number; a code keeps a no-break space, so "SAR 25.00" never splits over two lines. */
  prefix: string;
  /**
   * A round amount worth very roughly £1 (DECISIONS 22 Dec "DI-03 step C"). The limits written for pounds (award cap,
   * price caps, "gold per £1") are that many times larger here; it never converts a price.
   */
  perPound: number;
};

export const CURRENCY_INFO: Readonly<Record<Currency, Info>> = {
  GBP: { name: "British pound", sign: "£", prefix: "£", perPound: 1 },
  SAR: { name: "Saudi riyal", sign: "SAR", prefix: "SAR\u00a0", perPound: 5 },
  INR: { name: "Indian rupee", sign: "₹", prefix: "₹", perPound: 100 },
  PKR: { name: "Pakistani rupee", sign: "PKR", prefix: "PKR\u00a0", perPound: 200 },
};

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
/** GBP: 840 → "£8.40". A bill names its own currency: `formatBillAmount`. */
export const formatPence = (p: number): string => gbp.format(p / 100);

const twoDecimals = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * An amount in its own currency: "£25.00", "SAR 25.00", "₹25.00", "PKR 25.00". The signs come from the table above,
 * not from the runtime's locale data, which spells them differently from one browser version to the next.
 */
export function formatMoney(minor: number, currency: Currency): string {
  if (currency === "GBP") return formatPence(minor);
  const text = `${CURRENCY_INFO[currency].prefix}${twoDecimals.format(Math.abs(minor) / 100)}`;
  return minor < 0 ? `-${text}` : text;
}

/**
 * An amount for our own bills (PDF and mail): "£25.00", or the currency's code outside the UK, "INR 25.00": the PDF's
 * standard fonts have no rupee sign.
 */
export const formatBillAmount = (minor: number, currency: Currency): string =>
  currency === "GBP"
    ? formatPence(minor)
    : `${minor < 0 ? "-" : ""}${currency} ${twoDecimals.format(Math.abs(minor) / 100)}`;

/** Whole amounts without decimals: "£120", "SAR 120", "₹1,250.50". */
export const formatMoneyShort = (minor: number, currency: Currency): string =>
  minor % 100 === 0
    ? formatMoney(minor, currency).replace(/\.00$/, "")
    : formatMoney(minor, currency);

/** The spend that earns the "gold per £1" rate: "£1", "SAR 5", "₹100", "PKR 200". */
export const earnUnit = (currency: Currency): string =>
  `${CURRENCY_INFO[currency].prefix}${String(CURRENCY_INFO[currency].perPound)}`;

/** What someone typed without the currency's own sign in front ("£8" → "8", "sar 8" → "8"). */
export function stripSign(text: string, currency: Currency): string {
  const t = text.trim();
  const { sign } = CURRENCY_INFO[currency];
  return t.slice(0, sign.length).toUpperCase() === sign ? t.slice(sign.length).trimStart() : t;
}

/** £100,000 and its rough equals: the most a Market listing may ask or a bill may be, in minor units (the database repeats them). */
export const LISTING_PRICE_MAX: Readonly<Record<Currency, number>> = {
  GBP: 10_000_000,
  SAR: 50_000_000,
  INR: 1_000_000_000,
  PKR: 2_000_000_000,
};

/** Pound amounts written in our own starter texts ("£15 off your bill"), said in the shop's currency. */
export const localiseText = (text: string, currency: Currency): string =>
  currency === "GBP"
    ? text
    : text.replace(/£(\d+)/g, (_m, n: string) =>
        formatMoneyShort(Number(n) * 100 * CURRENCY_INFO[currency].perPound, currency).replace(
          "\u00a0",
          " ",
        ),
      );
