/**
 * The `/join` form's shared shapes (P2-08, PRODUCT §15). Client-safe and dependency-free: the form imports this
 * file only; the validators (src/lib/registration.ts, libphonenumber) stay on the server.
 */
import type { LngLat } from "./geo";
import type { ShopCategory } from "./shop-categories";

export const PLAN_CHOICES = ["monthly", "lifetime"] as const;
export type PlanChoice = (typeof PLAN_CHOICES)[number];
export const isPlanChoice = (v: unknown): v is PlanChoice =>
  typeof v === "string" && (PLAN_CHOICES as readonly string[]).includes(v);

/**
 * The plan cards. Display only: the admin records what was actually paid (P2-09). The prices follow the desktop
 * reference (screen 14) until the client confirms them (H-57, DECISIONS 2 Dec "P2-08 plan prices").
 */
export const PLANS: Record<
  PlanChoice,
  { label: string; pricePence: number; per: string; note: string }
> = {
  monthly: {
    label: "Monthly",
    pricePence: 1900,
    per: "/ month",
    note: "Flexible, cancel anytime",
  },
  lifetime: {
    label: "Lifetime",
    pricePence: 29900,
    per: "one-time",
    note: "One payment, no monthly fees",
  },
};

/** Field lengths (characters). The server refuses one over; the inputs carry the same `maxLength`. */
export const APPLICATION_LIMITS = {
  businessName: 80,
  tradingName: 80,
  ownerName: 80,
  email: 254,
  phone: 40,
  addressLine: 100,
  town: 100,
  postcode: 16,
  googleBusinessLink: 300,
  companiesHouseNumber: 16,
  /** DI-01: a company registration number outside the UK (an Indian CIN has 21 characters). */
  companyNumberOutsideUk: 30,
} as const;

/** What the form sends (raw strings; the server trims and checks everything). */
export type ApplicationInput = {
  /** DI-01: the shop's country code; missing = the UK (the form sends it only while it offers a choice). */
  country?: string | undefined;
  businessName: string;
  tradingName: string;
  category: string;
  ownerName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  town: string;
  postcode: string;
  /** The pin the applicant placed after a postcode lookup; null when they didn't (lookup down or skipped). */
  pin: LngLat | null;
  googleBusinessLink: string;
  companiesHouseNumber: string;
  plan: PlanChoice;
  termsAccepted: boolean;
};
export type ApplicationField = keyof ApplicationInput;

/** The validated application, as stored in `applications.payload` (empty optional fields are null). */
export type ApplicationPayload = {
  businessName: string;
  tradingName: string | null;
  category: ShopCategory;
  ownerName: string;
  email: string;
  /** E.164. */
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  town: string;
  /** UK: "NW1 7JR" spelling, always set. Outside the UK (DI-01): digits, or null when not given. */
  postcode: string | null;
  pin: LngLat | null;
  googleBusinessLink: string | null;
  companiesHouseNumber: string | null;
  plan: PlanChoice;
};
