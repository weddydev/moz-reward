import type { BadgeTone } from "@/components/ui/Badge";
import type { PlanType } from "@/lib/billing";

/** What the Plans page (server) hands the board (client): one row per shop plan, one per recent invoice. */
export type PlanRowView = {
  shopId: string;
  shop: string;
  code: string;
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
  pdfReady: boolean;
};
