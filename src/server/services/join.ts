import "server-only";
import { OVER_13_REQUIRED } from "@/features/join/profile-input";
import {
  AGE_MESSAGES,
  type AgeAnswer,
  ageAnswer,
  londonYearMonth,
  type YearMonth,
} from "@/lib/age";
import type { MemberId } from "@/lib/brand";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import { type CountryCode, phoneHomeOf } from "@/lib/countries";
import { isForeignNumber, type JoinAsks, RELOAD_TO_JOIN } from "@/lib/join-asks";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { mobileRefusalMessage } from "@/lib/mobile-copy";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { readOwnAgeState } from "@/server/repos/age";
import { recordConsentChange } from "@/server/repos/consents";
import { isOwnMember, joinOwnMembership } from "@/server/repos/memberships";
import {
  agreeOwnTerms,
  createOwnProfile,
  type NewProfile,
  ownTerms,
  readOwnProfile,
} from "@/server/repos/profiles";
import { findJoinableShop } from "@/server/repos/shops";
import { confirmAdult, type ConfirmAdultResult, countAgeAnswer } from "./age";
import { parseJoinMobile } from "./phone";
import { attributeAtJoin } from "./referrals";

/** The first-join details, cleaned except the phone: that is read here, as the shop's country (DI-02). */
export type JoinProfile = Omit<NewProfile, "phoneE164"> & {
  phone: string;
  /** The "I am 13 or over" box; required unless 18+ is asked instead (IC-4). */
  over13: boolean;
};

export type JoinInput = {
  shopCode: string;
  marketingOptIn: boolean;
  /** The consent wording version the customer saw; anything but the current one is refused. */
  consentVersion: string;
  /** The shop name the question showed ("Get offers and news from <name>?"); the stored hash is of the text
   *  the server renders now, so an answer given to an older name (renamed inside the 60 s landing cache, or a
   *  sheet open since before the rename) is refused like an outdated version. */
  consentShopName: string;
  /** IC-4: the Terms of Use version the customer ticked; null = no box was shown. Checked only when it is asked. */
  termsVersion: string | null;
  /** IC-4: the birth month and year, used only where 18+ is needed. Never stored, logged or sent back. */
  born: YearMonth | null;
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

/** IC-4: what the join asks of the caller, from the database as it is now. */
type JoinState = JoinAsks & { member: boolean; memberId: MemberId | null };

/** The refusal's words: the shop's country, or the number where the shop is in the UK. */
const adultsOnly = (country: string): string =>
  country === "GB" ? AGE_MESSAGES.joinNumber : AGE_MESSAGES.joinShop(country);

/**
 * The one rule for the sheet and the join. 18+ is needed when the shop or the mobile (stored, or `typedE164` on a
 * first join) is outside the UK. A current member's repeat scan is asked nothing (H2).
 */
async function readJoinState(
  scope: CustomerScope,
  shop: { id: string; country: string },
  tx: Transaction,
  typedE164: string | null = null,
): Promise<JoinState> {
  const own = await ownTerms(scope, tx);
  const memberId = own?.memberId ?? null;
  if (own && (await isOwnMember(scope, shop.id, tx)))
    return {
      member: true,
      memberId,
      needsProfile: false,
      termsVersion: null,
      age: "none",
      refusal: null,
    };
  const base = {
    member: false,
    memberId,
    needsProfile: own === null,
    termsVersion: own?.termsVersion === TERMS_OF_USE_VERSION ? null : TERMS_OF_USE_VERSION,
    refusal: null,
  };
  const abroad = shop.country !== "GB";
  if (!own) return { ...base, age: abroad || isForeignNumber(typedE164) ? "adult" : "over13" };
  const { adult, lockedUntil } = await readOwnAgeState(scope, tx);
  // The stored number is opened only when the answer depends on it.
  const needed =
    !adult && (abroad || isForeignNumber((await readOwnProfile(scope, tx))?.phoneE164 ?? null));
  if (!needed) return { ...base, age: "none" };
  return lockedUntil
    ? { ...base, age: "locked", refusal: adultsOnly(shop.country) }
    : { ...base, age: "adult" };
}

/** For the join sheet (IC-4): what to ask the signed-in customer at this shop. */
export function joinAsks(
  scope: CustomerScope,
  shop: { id: string; country: string },
): Promise<JoinAsks> {
  return transaction(scope, async (tx) => {
    const { needsProfile, termsVersion, age, refusal } = await readJoinState(scope, shop, tx);
    return { needsProfile, termsVersion, age, refusal };
  });
}

const refuseAge = (message: string): AppError =>
  new AppError("FORBIDDEN", message, { born: [message] });
const askAge = (): AppError =>
  new AppError("VALIDATION", undefined, { born: [AGE_MESSAGES.invalid] });

type JoinCheck = {
  shop: { id: string; name: string; country: string };
  state: JoinState;
  /** The cleaned first-join details with the number read; null when the caller has a profile. */
  profile: NewProfile | null;
};

/** Every check that writes nothing: wording, shop, details, terms, and whether an age answer is there to use. */
async function checkJoin(
  scope: CustomerScope,
  input: JoinInput,
  tx: Transaction,
): Promise<JoinCheck> {
  if (input.consentVersion !== MARKETING_CONSENT_VERSION)
    throw new AppError("CONFLICT", CONSENT_OUTDATED);
  const shop = await findJoinableShop(scope, input.shopCode, tx);
  if (shop.kind === "none") throw new AppError("NOT_FOUND", "We couldn't find that shop.");
  if (shop.kind === "gone") throw new AppError("FORBIDDEN", SHOP_NOT_JOINABLE);
  if (input.consentShopName !== shop.name) throw new AppError("CONFLICT", CONSENT_OUTDATED);

  let state = await readJoinState(scope, shop, tx);
  if (state.termsVersion !== null && input.termsVersion !== state.termsVersion)
    throw new AppError("CONFLICT", input.termsVersion === null ? RELOAD_TO_JOIN : CONSENT_OUTDATED);

  let profile: NewProfile | null = null;
  if (state.needsProfile) {
    if (!input.profile) throw new AppError("VALIDATION", PROFILE_REQUIRED);
    const { phone, over13, ...details } = input.profile;
    const mobile = parseJoinMobile(phone, {
      defaultCountry: phoneHomeOf(shop.country, input.phoneCountries),
      allowed: input.phoneCountries,
    });
    if (!mobile.ok)
      throw new AppError("VALIDATION", undefined, {
        "profile.phone": [mobileRefusalMessage(mobile.reason, input.phoneCountries)],
      });
    profile = { ...details, phoneE164: mobile.e164 };
    if (state.age === "over13" && isForeignNumber(mobile.e164)) state = { ...state, age: "adult" };
    if (state.age === "over13" && !over13)
      throw new AppError("VALIDATION", undefined, { "profile.over13": [OVER_13_REQUIRED] });
  }
  if (state.age === "locked") throw refuseAge(state.refusal ?? adultsOnly(shop.country));
  if (state.age === "adult" && !input.born) throw askAge();
  return { shop, state, profile };
}

/**
 * IC-4, before the join's transaction (the action's `before` step): every check, then the age answer. A new customer's
 * is only worked out here, so an under-18 leaves nothing but the sign-in account (M5). An existing customer's goes
 * through `confirmAdult` in a transaction of its own: an under-18 answer is kept for 12 months although the join is
 * refused, as on the Market. An answer that is used counts towards the age check's 10 an hour.
 */
export async function prepareJoin(scope: CustomerScope, input: JoinInput): Promise<void> {
  const { shop, state } = await transaction(scope, (tx) => checkJoin(scope, input, tx));
  if (state.age !== "adult" || !input.born) return;
  await countAgeAnswer(scope);
  const answer = state.needsProfile
    ? ageAnswer(input.born, londonYearMonth(new Date()))
    : (await confirmAdult(scope, input.born)).outcome;
  if (answer === "invalid") throw askAge();
  requireAdult(answer, shop.country);
}

/** Throws the refusal for every answer but an adult's. */
function requireAdult(
  answer: Exclude<AgeAnswer, "invalid"> | ConfirmAdultResult["outcome"],
  country: string,
): void {
  if (answer === "adult" || answer === "confirmed" || answer === "already") return;
  throw refuseAge(answer === "under_13" ? AGE_MESSAGES.under13 : adultsOnly(country));
}

/**
 * "Collect points" → join (PRODUCT §3, P1-04). In the caller's transaction, after `prepareJoin`: every check again →
 * profile (if missing) with the terms agreed → 18+ where needed → membership (idempotent) → consent record for a new
 * or re-opened membership. Re-scanning a joined shop changes nothing and writes no consent row. Restricted plans can
 * still be joined (PRODUCT §15). An under-18 answer throws here, so its refusal row goes with the rest (M5).
 */
export async function joinShop(
  scope: CustomerScope,
  input: JoinInput,
  tx: Transaction,
): Promise<JoinResult> {
  let { shop, state, profile } = await checkJoin(scope, input, tx);
  if (profile) {
    const made = await createOwnProfile(
      scope,
      { ...profile, termsVersion: TERMS_OF_USE_VERSION },
      tx,
    );
    // A parallel first join made the profile: it wins, so this join is checked again as an existing customer's.
    if (made.created) state = { ...state, memberId: made.memberId, termsVersion: null };
    else ({ shop, state, profile } = await checkJoin(scope, input, tx));
  }
  const { memberId } = state;
  if (!memberId) throw new Error("joinShop: no profile after creating one");
  if (state.termsVersion !== null) await agreeOwnTerms(scope, state.termsVersion, tx);
  if (state.age === "adult" && input.born)
    requireAdult((await confirmAdult(scope, input.born, tx)).outcome, shop.country);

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
