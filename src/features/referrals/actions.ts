"use server";

import { z } from "zod";
import { REFERRAL_BONUS_INVALID, REFERRAL_BONUS_MAX, REFERRAL_BONUS_MIN } from "@/lib/referrals";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import {
  ownInviteCode,
  type ReferralSettings,
  saveReferralSettings,
} from "@/server/services/referrals";

const shopId = z.uuid().transform((id) => id.toLowerCase());

/** 1–1000 whole gold (PRODUCT §10), stated in the schema as well as the service (P3-D close security L3). */
const bonusGold = z
  .number()
  .int(REFERRAL_BONUS_INVALID)
  .min(REFERRAL_BONUS_MIN, REFERRAL_BONUS_INVALID)
  .max(REFERRAL_BONUS_MAX, REFERRAL_BONUS_INVALID)
  .nullable();

/**
 * The invite card's "Get my invite link" (P3-11, PRODUCT §4): the caller's own code for a shop they're a current member
 * of, created on first use (one per membership, never changed). The member is the session user, never the input;
 * not a member now → NOT_FOUND. Returns the code only: the card already knows the shop's link.
 */
export const inviteCodeAction = defineAction({
  name: "referrals.invite-code",
  input: z.object({ shopId }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }): Promise<{ code: string }> => {
    if (!tx) throw new Error("referrals.invite-code runs in a transaction");
    const code = await ownInviteCode(scope, input.shopId, tx);
    if (!code) throw new AppError("NOT_FOUND");
    return { code };
  },
});

/**
 * Loyalty programme → Refer a friend → Save (P3-11, PRODUCT §10, §14): the bonus each side gets (1–1000 gold) or off.
 * Owner only (staff get FORBIDDEN; RLS refuses their write); read-only while the plan pauses changes (P2-10). The
 * service writes the audit row (`referral_settings.save`) only when the value changes. Fails closed when Redis is down:
 * the setting decides what approvals pay.
 */
export const saveReferralSettingsAction = defineAction({
  name: "referrals.settings.save",
  // `baseBonusGold`: the value the form was opened on (QA Q4 stale check; a stored value, so the same bounds or null).
  input: z.object({ shopId, bonusGold, baseBonusGold: bonusGold }).strict(),
  authorize: ({ shopId: id }, p) => requireShopRole(id, ["owner"], p),
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }): Promise<ReferralSettings> => {
    if (!tx) throw new Error("referrals.settings.save runs in a transaction");
    return saveReferralSettings(
      scope,
      { bonusGold: input.bonusGold, baseBonusGold: input.baseBonusGold },
      tx,
    );
  },
});
