import "server-only";
import {
  draftMarketplaceLegalPages,
  findLegalPage,
  LEGAL_PAGES,
  type LegalRegistry,
  missingLegalPages,
  missingMarketplaceLegalPages,
} from "@/content/legal";
import { GAME_RULES_PATH } from "@/lib/legal-paths";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { findFlagEnabled, upsertFlag } from "@/server/repos/flags";

/**
 * Known flags (ARCHITECTURE §3). Env override: FLAG_<KEY>=true|false wins over the DB. `ai_review_help` (review help,
 * P3-02b; the key keeps its first name) is turned on from the admin card, and on staging by the seed while no admin has
 * set it (`seedStagingReviewHelp`, src/server/db/seed.ts); both are audited. The environment can only force it off.
 */
export const FLAGS = {
  ai_review_help: "Review help: a suggested draft from what the customer chose and wrote",
  google_business_replies: "Reply to Google reviews via Business Profile API",
  game_rewards: "Shop rewards for Stack the Gold scores",
  game_paused: "Pause Stack the Gold: hides the Wallet game card and the game",
  marketplace: "Marketplace: customers list, browse and contact sellers (the Market tab)",
  broadcasts_paused:
    "Emergency stop for platform broadcasts: nothing is sent while on (a send in progress resumes when it goes off)",
} as const;
export type FlagKey = keyof typeof FLAGS;
export const FLAG_KEYS = Object.keys(FLAGS) as [FlagKey, ...FlagKey[]];

export function envOverride(
  key: FlagKey,
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean | undefined {
  const raw = source[`FLAG_${key.toUpperCase()}`]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === "true" || raw === "1" || raw === "on")
    return key === "ai_review_help" ? undefined : true;
  if (["false", "0", "off", "no", "disabled"].includes(raw)) return false;
  // Review help can only be forced off, so any other value someone set fails safe to off (FOLLOWUPS P3-A close).
  return key === "ai_review_help" ? false : undefined;
}

/**
 * P4-05 (C-213, COMPLIANCE §4: the marketplace can't go live without its Rules, Prohibited Items and Reporting
 * pages): why the `marketplace` flag can't be on in this environment, or null: a page missing, or still a draft
 * (until the solicitor signs it off, H-74). Production only; staging and the laptops run the Market on the drafts while
 * they are reviewed. Replaces P4-01's hard production force-off and is never weaker: as shipped, every page is a draft.
 */
export function marketplaceLegalProblem(
  source: Readonly<Record<string, string | undefined>> = process.env,
  pages: LegalRegistry = LEGAL_PAGES,
): string | null {
  if (source.APP_ENV !== "production") return null;
  const paths = (slugs: string[]): string => slugs.map((slug) => `/legal/${slug}`).join(", ");
  const missing = missingMarketplaceLegalPages(pages);
  if (missing.length > 0)
    return `The marketplace can't be turned on until its legal pages are live. Missing: ${paths(missing)}.`;
  // A draft isn't live text: production waits for the solicitor's sign-off (H-74), which drops `draft`.
  const drafts = draftMarketplaceLegalPages(pages);
  if (drafts.length > 0)
    return `The marketplace can't be turned on until its legal pages are signed off. Still a draft (H-74): ${paths(drafts)}.`;
  return null;
}

const GAME_RULES_SLUG = "game-rules";

/**
 * P5-05 (C-308, COMPLIANCE §5): why a shop can't switch Stack the Gold rewards on in this environment, or null: the
 * Game Rules page (free to play, no purchase, how rewards and the leaderboard work) is missing, or still a draft until
 * the solicitor signs it off (H-74). Production only, like `marketplaceLegalProblem`; it can only refuse (fail safe)
 * and never throws. Called by `saveGameRewardSettingsAction` (src/features/game/actions.ts) when rewards are on.
 */
export function gameRulesProblem(
  source: Readonly<Record<string, string | undefined>> = process.env,
  pages: LegalRegistry = LEGAL_PAGES,
): string | null {
  if (source.APP_ENV !== "production") return null;
  if (missingLegalPages([GAME_RULES_SLUG], pages).length > 0)
    return `Game rewards can't be turned on until the Game Rules page is live. Missing: ${GAME_RULES_PATH}.`;
  if (findLegalPage(GAME_RULES_SLUG, pages)?.draft === true)
    return `Game rewards can't be turned on until the Game Rules page is signed off. Still a draft (H-74): ${GAME_RULES_PATH}.`;
  return null;
}

/**
 * The boot check's verdict (src/server/boot.ts): in production, a server whose marketplace flag is on (by the DB row
 * or FLAG_MARKETPLACE) while a legal page is missing stops before serving. Pure, for its unit test.
 */
export function marketplaceBootProblem(
  dbEnabled: boolean,
  source: Readonly<Record<string, string | undefined>> = process.env,
  pages: LegalRegistry = LEGAL_PAGES,
): string | null {
  const problem = marketplaceLegalProblem(source, pages);
  if (!problem) return null;
  const on = envOverride("marketplace", source) ?? dbEnabled;
  return on ? `marketplace flag is on: ${problem}` : null;
}

const FLAG_READ = publicScope("feature flags are global configuration, readable by every request");

export async function isEnabled(
  key: FlagKey,
  pages: LegalRegistry = LEGAL_PAGES,
): Promise<boolean> {
  // P4-05: fail safe. A production marketplace with a legal page missing reads as off, whatever the DB or env says.
  if (key === "marketplace" && marketplaceLegalProblem(process.env, pages)) return false;
  const forced = envOverride(key);
  if (forced !== undefined) return forced;
  return (await findFlagEnabled(FLAG_READ, key)) ?? false;
}

/**
 * Admin toggles a flag. Called from the `setFeatureFlag` action, whose template runs this in a transaction
 * and writes the audit row in the same transaction. Turning the marketplace on in production while a legal page is
 * missing is refused with the reason (P4-05); turning it off is always allowed.
 */
export async function setFlag(
  scope: AdminScope,
  input: { key: FlagKey; enabled: boolean },
  tx?: Transaction,
  pages: LegalRegistry = LEGAL_PAGES,
): Promise<{ key: FlagKey; enabled: boolean }> {
  if (input.key === "marketplace" && input.enabled) {
    const problem = marketplaceLegalProblem(process.env, pages);
    if (problem) throw new AppError("CONFLICT", problem);
  }
  await upsertFlag(scope, { ...input, description: FLAGS[input.key] }, tx);
  return { key: input.key, enabled: input.enabled };
}
