import "server-only";
import { eq, sql } from "drizzle-orm";
import { MARKETING_CATEGORIES, type MarketingCategory } from "@/lib/notification-preferences";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { notificationPreferences } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * The customer's global marketing categories (P3-07; PRODUCT §9). No row = every category on. Written only together
 * with its consent record (`setNotificationCategory` in src/server/services/notification-preferences.ts; the
 * deferred trigger from 0099 refuses a change without one).
 */
export type CategoryPreferences = Record<MarketingCategory, boolean>;

const ALL_ON: CategoryPreferences = { offers: true, rewards: true, reminders: true };

export async function readOwnCategoryPreferences(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<CategoryPreferences> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          offers: notificationPreferences.offers,
          rewards: notificationPreferences.rewards,
          reminders: notificationPreferences.reminders,
        })
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, scope.userId)),
    tx,
  );
  return row ?? { ...ALL_ON };
}

/** Sets one category on the caller's own row (created on first change). */
export async function writeOwnCategory(
  scope: CustomerScope,
  tx: Transaction,
  category: MarketingCategory,
  enabled: boolean,
): Promise<void> {
  if (!(MARKETING_CATEGORIES as readonly string[]).includes(category))
    throw new Error("writeOwnCategory: unknown category");
  await withScope(
    scope,
    (q) =>
      q
        .insert(notificationPreferences)
        .values({ userId: scope.userId, [category]: enabled })
        .onConflictDoUpdate({
          target: notificationPreferences.userId,
          set: { [category]: enabled, updatedAt: sql`now()` },
        }),
    tx,
  );
}
