import "server-only";
import { eq } from "drizzle-orm";
import type { AdminScope, Scope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * `content_settings` key of review help's drafts per customer per day (P3-02b). The database lets only the admin owner
 * write it (RLS) and refuses a value outside 1–20 (trigger `content_settings_review_help_daily_valid`).
 */
export const REVIEW_HELP_DAILY_KEY = "review_help_daily_per_user";
const DESCRIPTION = "Review help: drafts per customer per UK day (1-20)";

/**
 * The raw stored value (`parseReviewHelpDaily` reads it); undefined when none is stored.
 * admin-scope: one global setting (no shop rows), read for the admin card as for every draft.
 */
export async function findReviewHelpDaily(scope: Scope, tx?: Transaction): Promise<unknown> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ value: contentSettings.value })
        .from(contentSettings)
        .where(eq(contentSettings.key, REVIEW_HELP_DAILY_KEY)),
    tx,
  );
  return row?.value;
}

/**
 * Stores the number and returns the value it replaces, for the audit row.
 * admin-scope: a write of a global setting (no shop rows), audited by the calling action.
 */
export async function upsertReviewHelpDaily(
  scope: AdminScope,
  perUser: number,
  tx: Transaction,
): Promise<unknown> {
  return withScope(
    scope,
    async (q) => {
      const [old] = await q
        .select({ value: contentSettings.value })
        .from(contentSettings)
        .where(eq(contentSettings.key, REVIEW_HELP_DAILY_KEY))
        .for("update");
      await q
        .insert(contentSettings)
        .values({
          key: REVIEW_HELP_DAILY_KEY,
          value: perUser,
          description: DESCRIPTION,
          updatedBy: scope.userId,
        })
        .onConflictDoUpdate({
          target: contentSettings.key,
          set: { value: perUser, updatedBy: scope.userId },
        });
      return old?.value;
    },
    tx,
  );
}
