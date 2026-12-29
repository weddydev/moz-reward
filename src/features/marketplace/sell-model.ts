/**
 * The sell form and My listings (P4-01 step G2, screen 11): pure helpers, client-safe. The form keeps what the
 * seller typed as text; `listingPayload` turns it into the action's input, and the server's schema
 * (`src/lib/marketplace/listing.ts`) is the judge: anything it can't read goes as it is, so its own message returns.
 */
import type { BadgeTone } from "@/components/ui/Badge";
import { formatDate } from "@/lib/format-date";
import type { ListingStatus, SellerType } from "@/lib/marketplace/listing-fields";
import { type Currency, stripSign } from "@/lib/money";

export type SellPhoto = { uploadId: string; url: string };

export type SellDraft = {
  title: string;
  description: string;
  /** The price as typed, in `currency` ("120", "12.50", "£1,200", "Free"). */
  price: string;
  /** DI-03: chosen on a new listing where more than one is offered; fixed after that. */
  currency: Currency;
  category: string;
  /** Blank on an edit keeps the number already given (the form never receives it). */
  phone: string;
  /** P4-03: "Hide my number" (buyers see that the seller hid it instead of Reveal number). */
  phoneHidden: boolean;
  area: string;
  sellerType: SellerType;
  businessName: string;
  businessAddress: string;
  rulesAccepted: boolean;
  photos: SellPhoto[];
};

export const emptyDraft = (): SellDraft => ({
  title: "",
  description: "",
  price: "",
  currency: "GBP",
  category: "",
  phone: "",
  phoneHidden: false,
  area: "",
  sellerType: "private",
  businessName: "",
  businessAddress: "",
  rulesAccepted: false,
  photos: [],
});

const PRICE = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/** "1,200", and for rupees the lakh grouping too ("1,20,000"). */
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;
const LAKHS = /^\d{1,3}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?$/;

/** Minor units from what the seller typed, or null when it isn't a price ("Free" and 0 are free). */
export function parsePrice(text: string, currency: Currency = "GBP"): number | null {
  const t = stripSign(text, currency);
  if (/^free$/i.test(t)) return 0;
  const rupees = currency === "INR" || currency === "PKR";
  const plain = THOUSANDS.test(t) || (rupees && LAKHS.test(t)) ? t.replace(/,/g, "") : t;
  const m = PRICE.exec(plain);
  if (!m) return null;
  const pounds = Number(m[1]);
  const pence = Number((m[2] ?? "").padEnd(2, "0"));
  return pounds * 100 + pence;
}

/** A stored price back in the field: whole pounds bare ("120"), else with pence ("12.50"). */
export function priceInputOf(pence: number): string {
  const pounds = Math.floor(pence / 100);
  const rest = pence % 100;
  return rest === 0 ? String(pounds) : `${String(pounds)}.${String(rest).padStart(2, "0")}`;
}

/** Characters as the server counts them (code points: an emoji is one). */
export const charCount = (s: string): number => Array.from(s).length;

export type ListingPayload = {
  title: string;
  description: string;
  pricePence: number;
  /** Sent only when it isn't pounds (the server reads none as GBP). */
  currency?: Currency;
  category: string;
  area: string;
  sellerType: SellerType;
  businessName?: string;
  businessAddress?: string;
  phone?: string;
  phoneHidden: boolean;
  photoIds: string[];
  rulesAccepted: boolean;
  listingId?: string;
  version?: number;
};

/** The create or edit action's input from the draft. */
export function listingPayload(
  d: SellDraft,
  edit?: { listingId: string; version: number },
): ListingPayload {
  const body: ListingPayload = {
    title: d.title,
    description: d.description,
    pricePence: parsePrice(d.price, d.currency) ?? Number.NaN,
    category: d.category,
    area: d.area,
    sellerType: d.sellerType,
    phoneHidden: d.phoneHidden,
    photoIds: d.photos.map((p) => p.uploadId),
    rulesAccepted: d.rulesAccepted,
  };
  if (d.currency !== "GBP") body.currency = d.currency;
  if (d.sellerType === "business") {
    body.businessName = d.businessName;
    body.businessAddress = d.businessAddress;
  }
  if (!edit || d.phone.trim() !== "") body.phone = d.phone;
  if (edit) {
    body.listingId = edit.listingId;
    body.version = edit.version;
  }
  return body;
}

/** The first message for each field the server named. */
export function fieldErrorsOf(
  fieldErrors: Record<string, string[] | undefined> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fieldErrors ?? {})) if (v?.[0]) out[k] = v[0];
  return out;
}

export type MyListingView = {
  label: string;
  tone: BadgeTone;
  edit: boolean;
  renew: boolean;
  sold: boolean;
  remove: boolean;
  /** When it ends, or when it ended and how. */
  line: string;
};

/**
 * What My listings shows for a listing and which actions it offers, as the service allows them (DECISIONS 10 Dec
 * step D (4)): under review → edit, delete; live → edit, renew, mark sold, delete; expired (still `active`
 * past its date) → edit, renew, delete; sold, ended or removed → nothing.
 */
export function myListingView(
  l: { status: ListingStatus; expiresAt: string; endedAt?: string | null; currency?: Currency },
  now: number,
): MyListingView {
  const ends = formatDate(new Date(l.expiresAt));
  const ended = l.endedAt ? formatDate(new Date(l.endedAt)) : ends;
  const none = { edit: false, renew: false, sold: false, remove: false };
  // IC-4: an open listing from before the Market was UK only. Buyers never see it; its owner may delete it.
  if ((l.currency ?? "GBP") !== "GBP" && (l.status === "active" || l.status === "pending_review"))
    return {
      label: "Not shown",
      tone: "closed",
      ...none,
      remove: true,
      line: "Not shown: the Market is UK only",
    };
  switch (l.status) {
    case "pending_review":
      return {
        label: "Under review",
        tone: "warning",
        ...none,
        edit: true,
        remove: true,
        line: "We check it before buyers can see it.",
      };
    case "active":
      if (Date.parse(l.expiresAt) <= now)
        return {
          label: "Expired",
          tone: "closed",
          edit: true,
          renew: true,
          sold: false,
          remove: true,
          line: `Ended ${ends}. Renew it for 30 more days.`,
        };
      return {
        label: "Live",
        tone: "open",
        edit: true,
        renew: true,
        sold: true,
        remove: true,
        line: `Ends ${ends}`,
      };
    case "sold":
      return { label: "Sold", tone: "closed", ...none, line: `Marked sold ${ended}` };
    case "ended":
      return { label: "Ended", tone: "closed", ...none, line: `Ended ${ended}` };
    case "removed":
      return {
        label: "Removed",
        tone: "danger",
        ...none,
        line: `Taken down by moderation ${ended}`,
      };
  }
}
