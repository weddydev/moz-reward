import type { BadgeTone } from "@/components/ui/Badge";
import type { PlanType } from "@/lib/billing";
import type { Currency } from "@/lib/money";

/** What the Plans page (server) hands the board (client): one row per shop plan, one per recent invoice. */
export type PlanRowView = {
  shopId: string;
  shop: string;
  code: string;
  /** The shop's currency: what its renewals are paid in. */
  currency: Currency;
  type: PlanType;
  /** "3 Dec 2026". */
  starts: string;
  expires: string | null;
  expiresOn: string | null;
  standing: { tone: BadgeTone; label: string };
  renewable: boolean;
};

export type InvoiceRowView = {
  id: string;
  number: string;
  shop: string;
  issued: string;
  amount: string;
  currency: Currency;
  pdfReady: boolean;
};
