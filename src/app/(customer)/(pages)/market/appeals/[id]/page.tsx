import { z } from "zod";
import { MarketDraftNotice } from "@/features/marketplace/MarketDraftNotice";
import { NotASellerAccount } from "@/features/marketplace/MarketStates";
import { AppealPage } from "@/features/moderation/AppealPage";
import { PortalNotFound } from "@/features/portal/StatePage";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import { loadMyListings, marketSellerScope } from "@/server/services/listing-own";
import { loadOwnAction } from "@/server/services/moderation-own";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Appeal a decision",
  robots: { index: false, follow: false },
};

/**
 * A moderation decision against the seller (P4-04 step E, plan §4.3): what happened, the reason they were given, and
 * their one appeal within 30 days. The inbox notice links here. Anyone else's action id, or an unknown one, is the
 * not-found page (`moderation_own_actions` returns the caller's own only), so an id tells nothing. The one Market page
 * not behind the `marketplace` flag (`isAppealPath`): a decision stays appealable while the Market is off.
 */
export default async function Appeal({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/appeals/[id]");
  // Open while the Market is off (P4-10, OSA complaints duty: FOLLOWUPS P4-A close S6); only the back link changes.
  const marketOn = await marketplaceOn();
  const scope = await marketSellerScope(principal);
  if (!scope) return <NotASellerAccount />;
  const id = z.uuid().safeParse((await params).id);
  const action = id.success ? await loadOwnAction(scope, id.data.toLowerCase()) : null;
  if (!action) return <PortalNotFound portal="customer" />;
  const listingTitle =
    action.itemKind === "listing"
      ? ((await loadMyListings(scope)).find((l) => l.id === action.targetId)?.title ?? null)
      : null;
  return (
    <AppealPage
      action={action}
      listingTitle={listingTitle}
      marketOn={marketOn}
      now={new Date().getTime()}
      notice={marketOn ? <MarketDraftNotice /> : null}
    />
  );
}
