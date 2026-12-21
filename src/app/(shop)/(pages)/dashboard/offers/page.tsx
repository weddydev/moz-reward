import { dropEndTime, parseOfferTab } from "@/features/offers/editor-model";
import { OffersBoard } from "@/features/offers/OffersBoard";
import { gateShopRoute } from "@/server/portal/gate";
import { loadOffersPage } from "@/server/services/offers";
import { readPlanView } from "@/server/services/plan-guard";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Offers" };

/**
 * The shop's offers (P3-04, PRODUCT §8, plan §5): the team reads them (an admin viewing the shop too); the owner
 * and staff the owner allowed create, re-post and end them. Every change goes through the offer actions.
 */
export default async function ShopOffersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/offers");
  const now = new Date();
  const [page, planView, params] = await Promise.all([
    loadOffersPage(scope, now),
    readPlanView(scope, now),
    searchParams,
  ]);
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6 sm:py-8">
      <OffersBoard
        shopId={shopId}
        tab={parseOfferTab(params.tab)}
        canManage={page.canManage}
        country={page.country}
        dropEnds={dropEndTime(now, page.country)}
        locks={{ offer: planView?.locks.offer ?? null, drop: planView?.locks.drop ?? null }}
        repost={page.repost ? { id: page.repost.id, title: page.repost.title } : null}
        offers={page.offers.map((o) => ({
          id: o.id,
          kind: o.kind,
          title: o.title,
          phase: o.phase,
          startsAt: o.startsAt,
          endsAt: o.endsAt,
          endedAt: o.endedAt,
          claimedCount: o.claimedCount,
          stockLimit: o.stockLimit,
          bannerUrl: o.banner?.url ?? null,
        }))}
      />
    </div>
  );
}
