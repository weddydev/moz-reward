import "server-only";
import type { FlagState } from "@/lib/flag-switches";
import { parseReviewHelpDaily, REVIEW_HELP_DAILY, reviewHelpDailyInput } from "@/lib/review-help";
import { type AdminScope, publicScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { findReviewHelpDaily, upsertReviewHelpDaily } from "@/server/repos/review-help-daily";
import { readFlagStates } from "./flags";

const DAILY_READ = publicScope(
  "review help's daily number is global configuration, readable by every request",
);

/** Drafts one customer may have in a UK day: the stored number, or 5 when none (or nothing valid) is stored. */
export async function reviewHelpDailyPerUser(): Promise<number> {
  return parseReviewHelpDaily(await findReviewHelpDaily(DAILY_READ));
}

export type ReviewHelpCard = {
  /** The switch: stored, in effect, and the environment's "off" when it wins. */
  flag: FlagState;
  perUser: number;
  stored: boolean;
  editable: boolean;
};

const READERS = new Set(["owner", "moderator"]);

/** The Content settings card (C-205): owner and moderator only; only the owner may change it. */
// admin-scope: global configuration with no shop rows; reading it isn't an admin.read of anyone's data
export async function readReviewHelpCard(scope: AdminScope): Promise<ReviewHelpCard> {
  if (!READERS.has(scope.role)) throw new AppError("FORBIDDEN");
  const [[flag], stored] = await Promise.all([
    readFlagStates(["ai_review_help"]),
    transaction(scope, (tx) => findReviewHelpDaily(scope, tx)),
  ]);
  if (!flag) throw new AppError("INTERNAL");
  const perUser = parseReviewHelpDaily(stored);
  return {
    flag,
    perUser,
    stored: stored !== undefined && perUser === stored,
    editable: scope.role === "owner",
  };
}

export const REVIEW_HELP_DAILY_SERVICE_MESSAGES = {
  invalid: `That number isn't allowed. Use ${String(REVIEW_HELP_DAILY.min)} to ${String(REVIEW_HELP_DAILY.max)}.`,
} as const;

/**
 * The admin owner changes the number; the action's template writes the audit row (from, to) in the same transaction.
 * Walls: the action's requireAdminRole(['owner']), the check here, RLS (only the owner writes the key) and the trigger.
 */
// admin-scope: an audited change of one global setting, owner only
export async function setReviewHelpDaily(
  scope: AdminScope,
  perUser: number,
  tx: Transaction,
): Promise<{ from: number | null; to: number }> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const parsed = reviewHelpDailyInput.safeParse({ perUser });
  if (!parsed.success) throw validationError(parsed.error);
  try {
    const old = await upsertReviewHelpDaily(scope, parsed.data.perUser, tx);
    return {
      from: old === undefined ? null : parseReviewHelpDaily(old),
      to: parsed.data.perUser,
    };
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.CHECK_VIOLATION && constraint === "content_settings_review_help_daily_valid") {
      throw new AppError("VALIDATION", REVIEW_HELP_DAILY_SERVICE_MESSAGES.invalid);
    }
    throw err;
  }
}
