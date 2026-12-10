import type { GameRewardSettings } from "@/lib/game/rewards";

/**
 * The owner's Stack the Gold reward fields on the Loyalty programme page (P4-07, PRODUCT §12). Pure and client-safe:
 * the platform's bounds as the form states them; the server action's zod, the service's platform check and the
 * database's CHECKs stay the walls.
 */

export type RewardBounds = { thresholdMin: number; thresholdMax: number; bonusMaxGold: number };

const n = (v: number): string => v.toLocaleString("en-GB");

/** Plain digits only (no decimals, signs or exponents), else NaN. */
const whole = (text: string): number => {
  const t = text.trim();
  return /^\d{1,4}$/.test(t) ? Number(t) : Number.NaN;
};

export const rewardHints = (b: RewardBounds): { threshold: string; bonusGold: string } => ({
  threshold: `${n(b.thresholdMin)}–${n(b.thresholdMax)}. The score a member must reach in one game.`,
  bonusGold: `1–${n(b.bonusMaxGold)} gold. Paid at most once a day to each member.`,
});

/**
 * Off: the saved threshold and bonus go back unchanged (the fields are hidden). On: a whole-number threshold inside
 * the platform's range and a bonus from 1 to the platform's maximum.
 */
export function parseRewardFields(
  fields: { on: boolean; threshold: string; bonus: string },
  b: RewardBounds,
  saved: GameRewardSettings,
):
  | { ok: true; value: GameRewardSettings }
  | { ok: false; errors: { threshold?: string; bonusGold?: string } } {
  if (!fields.on)
    return {
      ok: true,
      value: { enabled: false, threshold: saved.threshold, bonusGold: saved.bonusGold },
    };
  const threshold = whole(fields.threshold);
  const bonusGold = whole(fields.bonus);
  const errors: { threshold?: string; bonusGold?: string } = {};
  if (!(threshold >= b.thresholdMin && threshold <= b.thresholdMax))
    errors.threshold = `Choose a score from ${n(b.thresholdMin)} to ${n(b.thresholdMax)}.`;
  if (!(bonusGold >= 1 && bonusGold <= b.bonusMaxGold))
    errors.bonusGold = `Choose a bonus from 1 to ${n(b.bonusMaxGold)} gold.`;
  if (errors.threshold || errors.bonusGold) return { ok: false, errors };
  return { ok: true, value: { enabled: true, threshold, bonusGold } };
}
