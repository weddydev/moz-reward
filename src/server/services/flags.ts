import "server-only";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { findFlagEnabled, upsertFlag } from "@/server/repos/flags";

/**
 * Known flags (ARCHITECTURE §3). Env override: FLAG_<KEY>=true|false wins over the DB. `ai_review_help` (review help,
 * P3-02b; the key keeps its first name) is turned on only from the admin card: the environment can only force it off.
 */
export const FLAGS = {
  ai_review_help: "Review help: a suggested draft from what the customer chose and wrote",
  google_business_replies: "Reply to Google reviews via Business Profile API",
  game_rewards: "Shop rewards for Stack the Gold scores",
  game_paused: "Pause Stack the Gold: hides the Wallet game card and the game",
  marketplace: "Marketplace: customers list, browse and contact sellers (the Market tab)",
} as const;
export type FlagKey = keyof typeof FLAGS;
export const FLAG_KEYS = Object.keys(FLAGS) as [FlagKey, ...FlagKey[]];

export function envOverride(
  key: FlagKey,
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean | undefined {
  // P4-01 (design check SHOULD 11): the marketplace stays off in production until its legal pages ship. C-213: P4-05
  // replaces this hard guard with its legal-pages check.
  if (key === "marketplace" && source.APP_ENV === "production") return false;
  const raw = source[`FLAG_${key.toUpperCase()}`]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === "true" || raw === "1" || raw === "on")
    return key === "ai_review_help" ? undefined : true;
  if (["false", "0", "off", "no", "disabled"].includes(raw)) return false;
  // Review help can only be forced off, so any other value someone set fails safe to off (FOLLOWUPS P3-A close).
  return key === "ai_review_help" ? false : undefined;
}

const FLAG_READ = publicScope("feature flags are global configuration, readable by every request");

export async function isEnabled(key: FlagKey): Promise<boolean> {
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
  await upsertFlag(scope, { ...input, description: FLAGS[input.key] }, tx);
  return { key: input.key, enabled: input.enabled };
}
