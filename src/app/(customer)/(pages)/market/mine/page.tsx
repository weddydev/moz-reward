import { Plus } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import { MyListings } from "@/features/marketplace/MyListings";
import { ActiveCount, NotASellerAccount } from "@/features/marketplace/SellPage";
import { PortalNotFound } from "@/features/portal/StatePage";
import { ACTIVE_LISTINGS_MAX } from "@/lib/marketplace/listing-fields";
import { gateCustomerRoute, marketplaceOn } from "@/server/portal/gate";
import {
  countsTowardsLimit,
  loadMyListings,
  marketSellerScope,
} from "@/server/services/listing-own";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "My listings", robots: { index: false, follow: false } };

/** The seller's own listings in every state, with edit, renew, mark sold and delete (P4-01 step G2). */
export default async function Mine(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/market/mine");
  if (!(await marketplaceOn())) return <PortalNotFound portal="customer" />;
  const scope = await marketSellerScope(principal);
  if (!scope) return <NotASellerAccount />;
  const now = new Date().getTime();
  const listings = await loadMyListings(scope);
  const active = listings.filter((l) => countsTowardsLimit(l, now)).length;
  return (
    <div
      data-page="market-mine"
      className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-4 pt-6 pb-8 md:px-8 lg:max-w-[960px] lg:px-10 lg:pt-10"
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-h1">My listings</h1>
          <p className="text-body text-ink-2">
            Listings run for 30 days. Renew one to keep it up, or mark it sold.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ActiveCount count={active} max={ACTIVE_LISTINGS_MAX} />
          {listings.length > 0 ? (
            <TransitionLink
              href="/market/sell"
              prefetch={false}
              className={buttonClasses({ size: 46 })}
              data-testid="mine-sell"
            >
              <Icon icon={Plus} size={18} /> Sell an item
            </TransitionLink>
          ) : null}
        </div>
      </header>
      <MyListings listings={listings} now={now} />
    </div>
  );
}
