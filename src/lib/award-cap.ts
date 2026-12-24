import { z } from "zod";
import { CURRENCIES, CURRENCY_INFO, formatMoneyShort } from "./money";

/**
 * The platform cap per award (PRODUCT §5, C-97; P2-15 plan §5): what one approval may carry at most, in pence spent
 * and gold. Shared by the admin card's form and the service. The bounds are exactly `award_cap()`'s (0029), and the
 * database refuses anything else too (trigger `content_settings_award_cap_valid`, 0089), so a bad write can never make
 * the cap silently fall back to the default.
 */
export const AWARD_CAP_BOUNDS = {
  pence: { min: 100, max: 10_000_000 },
  gold: { min: 1, max: 100_000 },
} as const;

/** `award_cap()`'s answer when nothing valid is stored (£500, 500 gold). */
export const AWARD_CAP_DEFAULT = { pence: 50_000, gold: 500 } as const;

export type AwardCap = { pence: number; gold: number };

/**
 * What the cap comes to at a shop outside the UK, one amount per currency: `award_cap()`'s own rule (0146), the pence
 * times the currency's round factor, never above the most an amount may reach.
 */
export const awardCapAbroad = (pence: number): string[] =>
  CURRENCIES.filter((c) => c !== "GBP").map((c) =>
    formatMoneyShort(Math.min(pence * CURRENCY_INFO[c].perPound, AWARD_CAP_BOUNDS.pence.max), c),
  );

export const AWARD_CAP_MESSAGES = {
  pence: "Enter an amount from £1.00 to £100,000.00.",
  gold: "Enter whole gold from 1 to 100,000.",
} as const;

export const awardCapInput = z
  .object({
    pence: z
      .number({ error: AWARD_CAP_MESSAGES.pence })
      .int(AWARD_CAP_MESSAGES.pence)
      .min(AWARD_CAP_BOUNDS.pence.min, AWARD_CAP_MESSAGES.pence)
      .max(AWARD_CAP_BOUNDS.pence.max, AWARD_CAP_MESSAGES.pence),
    gold: z
      .number({ error: AWARD_CAP_MESSAGES.gold })
      .int(AWARD_CAP_MESSAGES.gold)
      .min(AWARD_CAP_BOUNDS.gold.min, AWARD_CAP_MESSAGES.gold)
      .max(AWARD_CAP_BOUNDS.gold.max, AWARD_CAP_MESSAGES.gold),
  })
  .strict();

/** A stored value read by `award_cap()`'s rule: anything it wouldn't use gives the default. */
export function parseAwardCap(value: unknown): AwardCap {
  const parsed = awardCapInput.safeParse(
    value && typeof value === "object" && !Array.isArray(value)
      ? {
          pence: (value as Record<string, unknown>)["pence"],
          gold: (value as Record<string, unknown>)["gold"],
        }
      : null,
  );
  return parsed.success ? parsed.data : { ...AWARD_CAP_DEFAULT };
}

/** "£1,234.50" / "1,234.50" in the form → pence; null when it isn't a whole-penny amount in the cap's bounds. */
export function poundsToCapPence(text: string): number | null {
  const v = text.trim().replace(/^£/, "").replace(/,/g, "");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(v)) return null;
  const [whole = "0", frac = ""] = v.split(".");
  const pence = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return pence >= AWARD_CAP_BOUNDS.pence.min && pence <= AWARD_CAP_BOUNDS.pence.max ? pence : null;
}

/** "1,000" / "1000" in the form → gold; null when it isn't a whole number in the cap's bounds. */
export function textToCapGold(text: string): number | null {
  const v = text.trim().replace(/,/g, "");
  if (!/^\d{1,6}$/.test(v)) return null;
  const gold = Number(v);
  return gold >= AWARD_CAP_BOUNDS.gold.min && gold <= AWARD_CAP_BOUNDS.gold.max ? gold : null;
}

/**
 * The step-up target of a cap change (design check LOW 1, MEDIUM 3): bound to the exact new values, so a grant
 * for one cap can't save another.
 */
export const awardCapTarget = (cap: AwardCap): string =>
  `award-cap:${String(cap.pence)}:${String(cap.gold)}`;
