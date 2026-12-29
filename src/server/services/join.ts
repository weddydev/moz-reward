import "server-only";
import type { MemberId } from "@/lib/brand";
import { type CountryCode, phoneHomeOf } from "@/lib/countries";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { mobileRefusalMessage } from "@/lib/mobile-copy";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { recordConsentChange } from "@/server/repos/consents";
import { joinOwnMembership } from "@/server/repos/memberships";
import { createOwnProfile, type NewProfile, ownMemberId } from "@/server/repos/profiles";
import { findJoinableShop } from "@/server/repos/shops";
import { parseJoinMobile } from "./phone";
import { attributeAtJoin } from "./referrals";

/** The first-join details, cleaned except the phone: that is read here, as the shop's country (DI-02). */
export type JoinProfile = Omit<NewProfile, "phoneE164"> & { phone: string };

export type JoinInput = {
  shopCode: string;
  marketingOptIn: boolean;
  /** The consent wording version the customer saw; anything but the current one is refused. */
  consentVersion: string;
  /** The shop name the question showed ("Get offers and news from <name>?"); the stored hash is of the text
   *  the server renders now, so an answer given to an older name (renamed inside the 60 s landing cache, or a
   *  sheet open since before the rename) is refused like an outdated version. */
  consentShopName: string;
  /** Required when the caller has no profile yet; ignored (never overwrites) when they have one. */
  profile: JoinProfile | null;
  /** DI-02: the countries whose mobiles this request may use; the caller reads the switch (SHOP_COUNTRIES). */
  phoneCountries: readonly CountryCode[];
  /**
   * P3-11: the invite code the shop's landing page carried (`?ref=`), if any. Used only by a first join; a rejoin or a
   * re-scan ignores it (C-72). Never changes the result: an unknown or abusive code is flagged, not refused.
   */
  referralCode?: string | null;
};

export type JoinResult = {
  shopId: string;
  membershipId: string;
  memberId: MemberId;
  /** True when this call created or re-opened the membership (first-join welcome on the shop page). */
  firstJoin: boolean;
};

/** Shown when the shop exists but isn't taking members (suspended, closed). */
export const SHOP_NOT_JOINABLE = "This shop isn't taking new members on Moz Rewards right now.";
export const CONSENT_OUTDATED =
  "The wording of this question has just changed. Please read it again and choose.";
export const PROFILE_REQUIRED = "Please complete your profile to join.";

/**
 * "Collect points" → join (PRODUCT §3, P1-04). In the caller's transaction: profile (if missing) → membership
 * (idempotent) → consent record for a new or re-opened membership. Re-scanning a joined shop changes nothing
 * and writes no consent row. Restricted plans can still be joined (PRODUCT §15).
 */
export async function joinShop(
  scope: CustomerScope,
  input: JoinInput,
  tx: Transaction,
): Promise<JoinResult> {
  if (input.consentVersion !== MARKETING_CONSENT_VERSION)
    throw new AppError("CONFLICT", CONSENT_OUTDATED);
  const shop = await findJoinableShop(scope, input.shopCode, tx);
  if (shop.kind === "none") throw new AppError("NOT_FOUND", "We couldn't find that shop.");
  if (shop.kind === "gone") throw new AppError("FORBIDDEN", SHOP_NOT_JOINABLE);
  if (input.consentShopName !== shop.name) throw new AppError("CONFLICT", CONSENT_OUTDATED);

  let memberId = await ownMemberId(scope, tx);
  if (!memberId) {
    if (!input.profile) throw new AppError("VALIDATION", PROFILE_REQUIRED);
    const { phone, ...details } = input.profile;
    const mobile = parseJoinMobile(phone, {
      defaultCountry: phoneHomeOf(shop.country, input.phoneCountries),
      allowed: input.phoneCountries,
    });
    if (!mobile.ok)
      throw new AppError("VALIDATION", undefined, {
        "profile.phone": [mobileRefusalMessage(mobile.reason, input.phoneCountries)],
      });
    memberId = (await createOwnProfile(scope, { ...details, phoneE164: mobile.e164 }, tx)).memberId;
  }

  const outcome = await joinOwnMembership(
    scope,
    { shopId: shop.id, marketingOptIn: input.marketingOptIn },
    tx,
  );
  if (outcome.kind !== "member") {
    await recordConsentChange(
      scope,
      {
        membershipId: outcome.membershipId,
        shopId: shop.id,
        optedIn: input.marketingOptIn,
        source: outcome.kind === "joined" ? "join" : "rejoin",
        shopName: shop.name,
      },
      tx,
    );
  }
  if (outcome.kind === "joined" && input.referralCode) {
    await attributeAtJoin(
      scope,
      { code: input.referralCode, membershipId: outcome.membershipId },
      tx,
    );
  }
  return {
    shopId: shop.id,
    membershipId: outcome.membershipId,
    memberId,
    firstJoin: outcome.kind !== "member",
  };
}
