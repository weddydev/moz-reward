import type { Portal } from "../routes";
import type { PortalLink } from "../switcher";

/** Plan states (PRODUCT §14); mirrors the `shop_status` enum. */
export type ShopStatus =
  "pending" | "active" | "expiring" | "grace" | "restricted" | "suspended" | "closed";

/** What the client shell components receive (serialisable; built by `src/server/portal/shell.ts`). */
export type ShellShop = { id: string; name: string; town: string | null; status: ShopStatus };

export type ShellProps = {
  portal: Portal;
  signedIn: boolean;
  portals: readonly PortalLink[];
  shops: readonly ShellShop[];
  activeShopId: string | null;
  /** The shop or admin role in this portal ("owner", "support"…); null in the customer portal. Display only. */
  role: string | null;
  /** Counts on nav items, by route path (the owner's awaiting-approval requests, P1-12); absent = none. */
  counts: Readonly<Record<string, number>>;
  /** Where a nav item leads instead of its path while it shows a count (P2-02: Requests → the Awaiting owner tab). */
  targets?: Readonly<Record<string, string>>;
  /** An admin viewing this shop read-only (P2-12): the shell shows the view banner and nothing that writes. */
  viewAs?: { shopName: string; endsAt: string };
};
