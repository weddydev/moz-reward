import "server-only";
import {
  draftMarketplaceLegalPages,
  findLegalPage,
  LEGAL_PAGES,
  type LegalRegistry,
  missingLegalPages,
  missingMarketplaceLegalPages,
} from "@/content/legal";
import { FLAG_STALE_MESSAGE, FLAG_STOP, flagInEffect, type FlagState } from "@/lib/flag-switches";
import { GAME_RULES_PATH } from "@/lib/legal-paths";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { findFlagEnabled, findFlags, lockFlag, upsertFlag } from "@/server/repos/flags";

/**
 * Known flags (ARCHITECTURE §3). Env override: FLAG_<KEY>=true|false wins over the DB. `ai_review_help` (review help,
 * P3-02b; the key keeps its first name) is turned on from the admin card, and on staging by the seed while no admin has
 * set it (`seedStagingReviewHelp`, src/server/db/seed.ts); both are audited. The environment can only force it off.
 * `review_access` also runs out and needs a code: ask `review-access.ts`, never `isEnabled`.
 */
export const FLAGS = {
  ai_review_help: "Review help: a suggested draft from what the customer chose and wrote",
  google_business_replies: "Reply to Google reviews via Business Profile API",
  game_rewards: "Shop rewards for Stack the Gold scores",
  game_paused: "Pause Stack the Gold: hides the Wallet game card and the game",
  marketplace: "Marketplace: customers list, browse and contact sellers (the Market tab)",
  broadcasts_paused:
    "Emergency stop for platform broadcasts: nothing is sent while on (a send in progress resumes when it goes off)",
  review_access:
    "Google Play reviewers' sign-in (W7): on only around a review; reads as off 14 days after it was set",
} as const;
export type FlagKey = keyof typeof FLAGS;
export const FLAG_KEYS = Object.keys(FLAGS) as [FlagKey, ...FlagKey[]];

/** Flags the environment can only force off, never on; any other value someone set fails safe to off. */
const ENV_OFF_ONLY: ReadonlySet<FlagKey> = new Set(["ai_review_help", "review_access"]);

export function envOverride(
  key: FlagKey,
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean | undefined {
  const raw = source[`FLAG_${key.toUpperCase()}`]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === "true" || raw === "1" || raw === "on")
    return ENV_OFF_ONLY.has(key) ? undefined : true;
  if (["false", "0", "off", "no", "disabled"].includes(raw)) return false;
  return ENV_OFF_ONLY.has(key) ? false : undefined;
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
 * P5-05 (C-308, COMPLIANCE §5): why Stack the Gold rewards can't be on in this environment, or null: the
 * Game Rules page (free to play, no purchase, how rewards and the leaderboard work) is missing, or still a draft until
 * the solicitor signs it off (H-74). Production only, like `marketplaceLegalProblem`; it can only refuse (fail safe)
 * and never throws. Asked when a shop turns its rewards on (`saveGameRewardSettingsAction`,
 * src/features/game/actions.ts), when an admin turns `game_rewards` on, and at every read of that flag.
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

/** Why a flag can't be on in this environment, or null: a legal page it needs isn't live (production only). */
function flagProblem(key: FlagKey, pages: LegalRegistry): string | null {
  if (key === "marketplace") return marketplaceLegalProblem(process.env, pages);
  if (key === "game_rewards") return gameRulesProblem(process.env, pages);
  return null;
}

const FLAG_READ = publicScope("feature flags are global configuration, readable by every request");

export async function isEnabled(
  key: FlagKey,
  pages: LegalRegistry = LEGAL_PAGES,
): Promise<boolean> {
  // P4-05, P5-14: fail safe. In production a Market or game rewards whose legal page isn't live reads as off,
  // whatever the DB or env says.
  if (flagProblem(key, pages)) return false;
  const forced = envOverride(key);
  if (forced !== undefined) return forced;
  return (await findFlagEnabled(FLAG_READ, key)) ?? false;
}

/**
 * fu-A-switches: what the admin cards show for some flags: the stored value, the one in effect on this server, and why
 * they differ. The environment is this process's own: the worker's isn't known here (the card says so). `ignoreEnv`
 * names flags read as if this server set nothing (E2E only, `storedFlagsForRequest`).
 */
export async function readFlagStates(
  keys: readonly FlagKey[],
  ignoreEnv: ReadonlySet<string> = new Set(),
): Promise<FlagState[]> {
  const rows = await findFlags(FLAG_READ, keys);
  return keys.map((key) => {
    const row = rows.get(key);
    const facts = {
      key,
      stored: row?.enabled ?? null,
      env: ignoreEnv.has(key) ? null : (envOverride(key) ?? null),
      problem: flagProblem(key, LEGAL_PAGES),
    };
    return { ...facts, on: flagInEffect(facts), version: row?.version ?? null };
  });
}

export type FlagChange = {
  key: FlagKey;
  enabled: boolean;
  /** The stored value it replaces; null when none was stored. */
  from: boolean | null;
  version: string;
};

/**
 * Admin sets a flag. Called from the `setFeatureFlag` action, whose template runs this in a transaction and writes the
 * audit row in the same transaction. Turning the Market (P4-05) or game rewards (C-308) on in production while a legal
 * page it needs isn't live is refused with the reason; turning it off is always allowed.
 * `base` is the version the admin's page showed (null: no row yet). Starting something again (`FLAG_STOP`) is refused
 * when the row has changed since; a stop never is. Without a `base` nothing is compared: the action never lets a start
 * through without one.
 */
// admin-scope: a write of a global switch (no shop rows), audited by the calling action
export async function setFlag(
  scope: AdminScope,
  input: { key: FlagKey; enabled: boolean; base?: string | null | undefined },
  tx?: Transaction,
  pages: LegalRegistry = LEGAL_PAGES,
): Promise<FlagChange> {
  if (!tx) return transaction(scope, (own) => setFlag(scope, input, own, pages));
  const { key, enabled } = input;
  if (enabled) {
    const problem = flagProblem(key, pages);
    if (problem) throw new AppError("CONFLICT", problem);
  }
  const old = await lockFlag(scope, key, tx);
  const guarded = enabled !== FLAG_STOP[key] && input.base !== undefined;
  if (guarded && (old?.version ?? null) !== input.base)
    throw new AppError("CONFLICT", FLAG_STALE_MESSAGE);
  const version = await upsertFlag(
    scope,
    { key, enabled, description: FLAGS[key] },
    tx,
    guarded && old === undefined,
  );
  // No row when we looked, one now: someone else's change got in first.
  if (version === undefined) throw new AppError("CONFLICT", FLAG_STALE_MESSAGE);
  return { key, enabled, from: old?.enabled ?? null, version };
}
