import { LazyWalletOffersPrompt } from "@/features/notifications/LazyWalletOffersPrompt";
import { readyRewardView } from "@/features/rewards/view";
import { firstNameOf, greeting } from "@/features/wallet/view";
import { WalletPage } from "@/features/wallet/WalletPage";
import { MARKETING_CONSENT_VERSION, marketingConsentParts } from "@/lib/marketing-consent";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { listOwnOffersPromptShops } from "@/server/repos/memberships";
import { ownMemberCard } from "@/server/repos/profiles";
import { readOwnReadyRewards } from "@/server/repos/redemptions";
import { isEnabledForRequest } from "@/server/services/flags-request";
import { countInboxUnread } from "@/server/services/notification-inbox";
import { loadWallet } from "@/server/services/wallet";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Wallet" };

/**
 * The customer's Wallet `/wallet` (P1-07): their own memberships only (customer scope + RLS). Rendered per
 * request: progress changes with every approval, and pull-to-refresh re-renders it on the server.
 */
export default async function Wallet(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/wallet");
  const scope = await requireCustomer(principal);
  const now = new Date();
  const [view, profile, ready, unread, paused, [askShop = null]] = await Promise.all([
    loadWallet(scope, now),
    ownMemberCard(scope),
    readOwnReadyRewards(scope, { now }),
    countInboxUnread(scope),
    isEnabledForRequest("game_paused"),
    listOwnOffersPromptShops(scope, { limit: 1 }),
  ]);
  return (
    <WalletPage
      view={view}
      greeting={greeting(now, firstNameOf(profile?.fullName))}
      rewards={ready.map(readyRewardView)}
      unread={unread.all}
      game={!paused}
      offersPrompt={
        <LazyWalletOffersPrompt
          shop={
            askShop && {
              ...askShop,
              consent: {
                version: MARKETING_CONSENT_VERSION,
                ...marketingConsentParts(askShop.name),
              },
            }
          }
        />
      }
    />
  );
}
