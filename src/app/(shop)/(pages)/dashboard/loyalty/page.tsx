import { GameRewardCard } from "@/features/game/GameRewardCard";
import { LoyaltySettings } from "@/features/loyalty/LoyaltySettings";
import { historyView } from "@/features/loyalty/view";
import { ReferralSettings } from "@/features/referrals/ReferralSettings";
import { currencyOf } from "@/lib/money";
import { publicImageUrl } from "@/server/images/cdn";
import { gateShopRoute } from "@/server/portal/gate";
import { listProgrammeVersions } from "@/server/repos/loyalty";
import { readShopCountry } from "@/server/repos/shop-settings";
import { readGameRewardSettings } from "@/server/services/game";
import { readPlanView } from "@/server/services/plan-guard";
import { readReferralSettings } from "@/server/services/referrals";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Loyalty programme" };

/**
 * Loyalty programme settings (P1-05, PRODUCT §6, §14): the shop owner only; staff get the 403 page. Happy hour (P3-09),
 * Refer a friend (P3-11) and Stack the Gold rewards (P4-07) have their own forms on it.
 */
export default async function ShopLoyaltyPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/loyalty");
  const [versions, planView, referrals, gameRewards, country] = await Promise.all([
    listProgrammeVersions(scope),
    readPlanView(scope),
    readReferralSettings(scope),
    readGameRewardSettings(scope),
    readShopCountry(scope),
  ]);
  const latest = versions.at(-1);
  const now = new Date();
  const key = latest?.mainReward.imageKey;
  // C-61: the latest version's picture; the form sends its upload back unchanged unless the owner changes it.
  const rewardPicture =
    latest?.mainRewardUploadId && key
      ? { uploadId: latest.mainRewardUploadId, url: publicImageUrl(key) }
      : null;
  return (
    <LoyaltySettings
      shopId={shopId}
      rewardPicture={rewardPicture}
      planLock={planView?.locks.edit ?? null}
      referral={
        <ReferralSettings
          shopId={shopId}
          bonusGold={referrals.bonusGold}
          planLock={planView?.locks.edit ?? null}
        />
      }
      game={
        <GameRewardCard
          shopId={shopId}
          settings={gameRewards}
          planLock={planView?.locks.edit ?? null}
        />
      }
      currency={currencyOf(country)}
      country={country}
      serverNow={now.toISOString()}
      {...historyView(versions, now, currencyOf(country))}
    />
  );
}
