import { z } from "zod";

/**
 * Stack the Gold rewards (P4-07, PRODUCT §12): the platform's single settings row, a shop's reward settings and
 * the daily rules a session start applies. The database repeats every bound (CHECKs, the insert guard); these are
 * the form and service side.
 */

/** Static bounds the database checks, whatever the platform row says. */
export const GAME_LIMITS = {
  eligiblePlaysPerDay: { min: 1, max: 10 },
  bonusMaxGold: { min: 1, max: 100 },
  threshold: { min: 1, max: 1_000 },
} as const;

export type GamePlatformSettings = {
  eligiblePlaysPerDay: number;
  bonusMaxGold: number;
  thresholdMin: number;
  thresholdMax: number;
};

/** Seeded platform row (P4-09 adds its editor). */
export const GAME_PLATFORM_DEFAULTS: GamePlatformSettings = {
  eligiblePlaysPerDay: 10,
  bonusMaxGold: 50,
  thresholdMin: 5,
  thresholdMax: 200,
};

/** What the Loyalty page suggests when a shop switches rewards on ("small": ≤ 5% of the default ingot; DECISIONS). */
export const GAME_REWARD_SUGGESTED = { threshold: 20, bonusGold: 10 } as const;

const whole = (min: number, max: number) => z.int().min(min).max(max);

export const gamePlatformSettingsSchema = z
  .object({
    eligiblePlaysPerDay: whole(
      GAME_LIMITS.eligiblePlaysPerDay.min,
      GAME_LIMITS.eligiblePlaysPerDay.max,
    ),
    bonusMaxGold: whole(GAME_LIMITS.bonusMaxGold.min, GAME_LIMITS.bonusMaxGold.max),
    thresholdMin: whole(GAME_LIMITS.threshold.min, GAME_LIMITS.threshold.max),
    thresholdMax: whole(GAME_LIMITS.threshold.min, GAME_LIMITS.threshold.max),
  })
  .refine((s) => s.thresholdMin <= s.thresholdMax, {
    path: ["thresholdMax"],
    message: "The highest threshold can't be below the lowest.",
  });

export type GameRewardSettings = { enabled: boolean; threshold: number; bonusGold: number };

/**
 * A shop's reward settings. On: threshold and bonus inside the platform's bounds. Off: only the static bounds, so
 * a saved draft still saves after the platform tightens its range.
 */
export function gameRewardSettingsSchema(
  platform: GamePlatformSettings,
): z.ZodType<GameRewardSettings> {
  return z
    .object({
      enabled: z.boolean(),
      threshold: whole(GAME_LIMITS.threshold.min, GAME_LIMITS.threshold.max),
      bonusGold: whole(GAME_LIMITS.bonusMaxGold.min, GAME_LIMITS.bonusMaxGold.max),
    })
    .superRefine((s, ctx) => {
      if (!s.enabled) return;
      if (s.threshold < platform.thresholdMin || s.threshold > platform.thresholdMax)
        ctx.addIssue({
          code: "custom",
          path: ["threshold"],
          message: `Choose a score from ${String(platform.thresholdMin)} to ${String(platform.thresholdMax)}.`,
        });
      if (s.bonusGold > platform.bonusMaxGold)
        ctx.addIssue({
          code: "custom",
          path: ["bonusGold"],
          message: `The bonus can be at most ${String(platform.bonusMaxGold)} gold.`,
        });
    });
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** The threshold and bonus a rewarded session keeps from its start: the shop's values clamped to the platform row. */
export function rewardSnapshot(
  shop: Pick<GameRewardSettings, "threshold" | "bonusGold">,
  platform: GamePlatformSettings,
): { threshold: number; bonusGold: number } {
  return {
    threshold: clamp(shop.threshold, platform.thresholdMin, platform.thresholdMax),
    bonusGold: clamp(shop.bonusGold, GAME_LIMITS.bonusMaxGold.min, platform.bonusMaxGold),
  };
}

/** Gold paid for a reward: the snapshot, never more than the platform maximum at pay time (design check LOW 16). */
export const payableBonus = (snapshot: number, platformMax: number): number =>
  Math.min(snapshot, platformMax);

/** Why a play for a shop is or isn't a rewarded play (the start screen says which before play). */
export type StartEligibility = "eligible" | "off" | "staff" | "earned_today" | "used_up";

/**
 * Whether a session started for a shop is eligible for the reward. Checked in this order: the `game_rewards` kill
 * switch and the shop's own switch; staff never earn at their own shop (no self-award, PRODUCT §16); today's bonus
 * already pending or paid there (no rewarded play spent); the daily cap across all shops (counted at start).
 */
export function startEligibility(s: {
  rewardsOn: boolean;
  shopEnabled: boolean;
  isStaff: boolean;
  earnedToday: boolean;
  eligibleToday: number;
  cap: number;
}): StartEligibility {
  if (!s.rewardsOn || !s.shopEnabled) return "off";
  if (s.isStaff) return "staff";
  if (s.earnedToday) return "earned_today";
  if (s.eligibleToday >= s.cap) return "used_up";
  return "eligible";
}
