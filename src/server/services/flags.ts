import "server-only";
import { AI_CAP_DEFAULT_PENCE } from "@/lib/ai-cap";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { insertAiCapIfMissing } from "@/server/repos/ai-cap";
import { findFlagEnabled, upsertFlag } from "@/server/repos/flags";

/**
 * Known flags (ARCHITECTURE §3). Env override: FLAG_<KEY>=true|false wins over the DB. `ai_review_help` spends money,
 * so the environment can only force it off, and it is off while `AI_API_KEY` is unset (P3-02).
 */
export const FLAGS = {
  ai_review_help: "AI help when writing a review",
  google_business_replies: "Reply to Google reviews via Business Profile API",
  game_rewards: "Shop rewards for Stack the Gold scores",
} as const;
export type FlagKey = keyof typeof FLAGS;
export const FLAG_KEYS = Object.keys(FLAGS) as [FlagKey, ...FlagKey[]];

export function envOverride(
  key: FlagKey,
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean | undefined {
  const raw = source[`FLAG_${key.toUpperCase()}`]?.trim().toLowerCase();
  if (raw === "true" || raw === "1" || raw === "on")
    return key === "ai_review_help" ? undefined : true;
  if (raw === "false" || raw === "0" || raw === "off") return false;
  return undefined;
}

const FLAG_READ = publicScope("feature flags are global configuration, readable by every request");

/** The worker has no AI key, so there `ai_review_help` always reads as off (its stored row may still be on). */
export async function isEnabled(key: FlagKey): Promise<boolean> {
  if (key === "ai_review_help" && !env().AI_API_KEY) return false;
  const forced = envOverride(key);
  if (forced !== undefined) return forced;
  return (await findFlagEnabled(FLAG_READ, key)) ?? false;
}

/**
 * Admin toggles a flag. Called from the `setFeatureFlag` action, whose template runs this in a transaction
 * and writes the audit row in the same transaction.
 */
export async function setFlag(
  scope: AdminScope,
  input: { key: FlagKey; enabled: boolean },
  tx?: Transaction,
): Promise<{ key: FlagKey; enabled: boolean }> {
  if (input.key === "ai_review_help" && input.enabled) {
    if (!env().AI_API_KEY)
      throw new AppError(
        "CONFLICT",
        "AI review help needs its API key before it can be turned on.",
      );
    // Production is never seeded, so the default cap is stored here; a cap already stored stays.
    await insertAiCapIfMissing(scope, AI_CAP_DEFAULT_PENCE, tx);
  }
  await upsertFlag(scope, { ...input, description: FLAGS[input.key] }, tx);
  return { key: input.key, enabled: input.enabled };
}
