import type { BadgeTone } from "@/components/ui/Badge";
import type { ShopStatus } from "@/lib/loyalty/redeem";

/** Client-safe labels for the admin Shops pages (P2-12). */

/** The statuses the filter offers, in the order shown. */
export const SHOP_STATUS_FILTERS = [
  "active",
  "expiring",
  "grace",
  "restricted",
  "suspended",
  "closed",
  "pending",
] as const satisfies readonly ShopStatus[];

export const SHOP_STATUS: Readonly<Record<ShopStatus, { label: string; tone: BadgeTone }>> = {
  pending: { label: "Pending", tone: "neutral" },
  active: { label: "Active", tone: "open" },
  expiring: { label: "Expiring", tone: "warning" },
  grace: { label: "Grace period", tone: "warning" },
  restricted: { label: "Restricted", tone: "warning" },
  suspended: { label: "Suspended", tone: "warning" },
  closed: { label: "Closed", tone: "closed" },
};
