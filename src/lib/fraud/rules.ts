import { REFERRAL_FLAG_RULES } from "@/lib/referral-flags";

/**
 * Fraud monitor rules (P4-08, PRODUCT §16; plan docs/plans/p4-08.md §2). Pure predicates over numbers the rule
 * jobs read from their aggregates; each is unit-tested at both sides of its boundary. Code constants, not
 * settings: no editor can weaken a rule. A rule job evaluates only after the award, score, referral or request
 * committed, so a rule never blocks the money path.
 */

/** Every `fraud_flags.rule` value (names already in use are kept as they are). */
export const FRAUD_RULES = {
  awardOverShopAverage: "award_over_shop_average",
  customerDailyAwards: "customer_daily_awards",
  staffCustomerWeekly: "staff_customer_weekly",
  awardSameDevice: "award_same_device",
  awardToTeamMember: "award_to_team_member",
  deviceManyAccounts: "device_many_accounts",
  deviceSignalCap: "device_signal_cap",
  gameScoreImplausible: "game_score_implausible",
  gameScorePattern: "game_score_pattern",
  referralUnknownCode: REFERRAL_FLAG_RULES.unknown,
  referralOtherShop: REFERRAL_FLAG_RULES.other_shop,
  referralSelf: REFERRAL_FLAG_RULES.self,
  referralSameDevice: REFERRAL_FLAG_RULES.sameDevice,
  referralAwardReversed: REFERRAL_FLAG_RULES.reversed,
  referralVelocity: "referral_velocity",
  requestFarFromShop: "request_far_from_shop",
} as const;
export type FraudRule = (typeof FRAUD_RULES)[keyof typeof FRAUD_RULES];

export const FRAUD_LIMITS = {
  /** Rule 1: an award above this multiple of the shop's average award is flagged … */
  shopAverageMultiple: 3,
  /** … high severity above this multiple. */
  shopAverageHighMultiple: 10,
  /** The average covers the previous 30 UK days and today before this award … */
  shopAverageWindowDays: 30,
  /** … and says nothing below this many awards in the window (DECISIONS: minimum sample). */
  shopAverageMinSample: 20,
  /** Rule 2: awards to one customer in a UK day, across all shops; more is flagged. */
  customerDailyAwards: 10,
  /** Rule 3: awards by one team member to one customer at one shop in an ISO week; more is flagged … */
  staffCustomerWeekly: 5,
  /** … high severity above this. */
  staffCustomerWeeklyHigh: 10,
  /** Rule 4: device signals kept and compared over this many days (C-102). */
  deviceLookbackDays: 90,
  /** Rule 6: customer accounts signed in on one device key in this many days … */
  deviceAccountsWindowDays: 30,
  /** … more than this is flagged (low) … */
  deviceAccounts: 3,
  /** … medium from this many. */
  deviceAccountsMedium: 8,
  /** Rule 6b: new device rows per user per UK day; the cap row is flagged and the definer drops the rest. */
  deviceSignalDailyCap: 50,
  /** Rule 7 (C6): a `too_fast` / `burst` refusal below this score is low severity (a fast-tapping child). */
  gameImplausibleLowScore: 20,
  /** Rule 8: perfect drops per drop above `num / den` (0.8) … */
  gamePatternRatio: { num: 4, den: 5 },
  /** … over at least this many drops. */
  gamePatternMinDrops: 25,
  /** Rule 9: qualifying referrals per referrer per UK day; more is flagged. */
  referralsPerDay: 3,
  /** Rule 10: a request further than this from the shop (km, after rounding to 0.1) is flagged (low) … */
  farFromShopKm: 3,
  /** … medium beyond this. */
  farFromShopMediumKm: 50,
  /** … and only with a position the browser says is accurate to this many metres. */
  farFromShopMaxAccuracyM: 1_000,
} as const;

function whole(n: number, what: string): bigint {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`${what} must be a whole number ≥ 0`);
  }
  return BigInt(n);
}

/** An award's gold against its shop's window: n awards worth `windowGold` (this award not included). */
export type ShopAverageInput = { gold: number; windowAwards: number; windowGold: number };

/**
 * Rule 1: `gold > multiple × windowGold / windowAwards`, as integers (`gold × n > multiple × sum`), so "exactly 3×"
 * is exact. Silent below the minimum sample.
 */
function aboveShopAverage(a: ShopAverageInput, multiple: number): boolean {
  const gold = whole(a.gold, "gold");
  const n = whole(a.windowAwards, "windowAwards");
  const sum = whole(a.windowGold, "windowGold");
  if (n < BigInt(FRAUD_LIMITS.shopAverageMinSample)) return false;
  return gold * n > BigInt(multiple) * sum;
}

export const overShopAverage = (a: ShopAverageInput): boolean =>
  aboveShopAverage(a, FRAUD_LIMITS.shopAverageMultiple);

/** Rule 1's high-severity bound (> 10×). */
export const farOverShopAverage = (a: ShopAverageInput): boolean =>
  aboveShopAverage(a, FRAUD_LIMITS.shopAverageHighMultiple);

/** The award as a multiple of the shop average, rounded to 0.1 (evidence); null when the window holds no gold. */
export function shopAverageRatio(a: ShopAverageInput): number | null {
  const gold = whole(a.gold, "gold");
  const n = whole(a.windowAwards, "windowAwards");
  const sum = whole(a.windowGold, "windowGold");
  if (sum === 0n || n === 0n) return null;
  // Tenths, rounded half up, in integers: round(10 × gold × n / sum).
  const tenths = (20n * gold * n + sum) / (2n * sum);
  return Number(tenths) / 10;
}

/** Rule 2: the day's award count for the customer, this award included. */
export const tooManyDailyAwards = (awardsToday: number): boolean =>
  whole(awardsToday, "awardsToday") > BigInt(FRAUD_LIMITS.customerDailyAwards);

/** Rule 3: the week's count for one team member, customer and shop, this award included. */
export const tooManyWeeklyAwards = (awardsThisWeek: number): boolean =>
  whole(awardsThisWeek, "awardsThisWeek") > BigInt(FRAUD_LIMITS.staffCustomerWeekly);

/** Rule 4: device keys the team member and the customer share (a count from the definer). */
export const sharedDevice = (a: { shared: number }): boolean => whole(a.shared, "shared") >= 1n;

/** Rule 5 (C-98): the customer is an active owner or staff member of the awarding shop (self-awards never get here). */
export const awardToTeamMember = (a: { customerOnTeam: boolean }): boolean => a.customerOnTeam;

/** Rule 6: distinct customer accounts signed in on one device key in the window. */
export const tooManyDeviceAccounts = (accounts: number): boolean =>
  whole(accounts, "accounts") > BigInt(FRAUD_LIMITS.deviceAccounts);

/** Rule 6b: new device rows for one user today; the cap row itself is flagged. */
export const deviceSignalCapReached = (newRowsToday: number): boolean =>
  whole(newRowsToday, "newRowsToday") >= BigInt(FRAUD_LIMITS.deviceSignalDailyCap);

/** Rule 8: a scored session's perfect drops against all its drops (`perfects / drops > 0.8`, ≥ 25 drops). */
export function implausibleGamePattern(a: { perfects: number; drops: number }): boolean {
  const perfects = whole(a.perfects, "perfects");
  const drops = whole(a.drops, "drops");
  if (perfects > drops) throw new RangeError("perfects can't exceed drops");
  if (drops < BigInt(FRAUD_LIMITS.gamePatternMinDrops)) return false;
  const { num, den } = FRAUD_LIMITS.gamePatternRatio;
  return perfects * BigInt(den) > drops * BigInt(num);
}

/** Rule 9: qualifying referrals for one referrer today, this one included. */
export const tooManyDailyReferrals = (qualifiedToday: number): boolean =>
  whole(qualifiedToday, "qualifiedToday") > BigInt(FRAUD_LIMITS.referralsPerDay);

/** Rule 10: a rounded distance (km) and the position's accuracy (m). */
export const farFromShop = (a: { distanceKm: number; accuracyM: number }): boolean =>
  a.accuracyM <= FRAUD_LIMITS.farFromShopMaxAccuracyM && a.distanceKm > FRAUD_LIMITS.farFromShopKm;
