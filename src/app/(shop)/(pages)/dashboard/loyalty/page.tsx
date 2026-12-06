import { LoyaltySettings } from "@/features/loyalty/LoyaltySettings";
import { historyView } from "@/features/loyalty/view";
import { ReferralSettings } from "@/features/referrals/ReferralSettings";
import { publicImageUrl } from "@/server/images/cdn";
import { gateShopRoute } from "@/server/portal/gate";
import { listProgrammeVersions } from "@/server/repos/loyalty";
import { readPlanView } from "@/server/services/plan-guard";
import { readReferralSettings } from "@/server/services/referrals";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Loyalty programme" };

/**
 * Loyalty programme settings (P1-05, PRODUCT §6, §14): the shop owner only; staff get the 403 page. Happy hour (P3-09)
 * and Refer a friend (P3-11) have their own forms on it.
 */
export default async function ShopLoyaltyPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/loyalty");
  const [versions, planView, referrals] = await Promise.all([
    listProgrammeVersions(scope),
    readPlanView(scope),
    readReferralSettings(scope),
  ]);
  const latest = versions.at(-1);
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
      {...historyView(versions, new Date())}
    />
  );
}
