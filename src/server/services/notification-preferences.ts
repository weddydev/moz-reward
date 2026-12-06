import "server-only";
import type { MarketingCategory } from "@/lib/notification-preferences";
import type { CustomerScope } from "@/server/authz/scope";
import { transaction } from "@/server/repos/_base";
import { recordConsentChange } from "@/server/repos/consents";
import {
  type CategoryPreferences,
  readOwnCategoryPreferences,
  writeOwnCategory,
} from "@/server/repos/notification-preferences";

/**
 * Turns one of the caller's global marketing categories on or off (P3-07; MUST 15): the preference and its consent
 * record (who, when, wording version) in one transaction. Unchanged → nothing written, so a double tap records nothing.
 * Takes effect at the next send: every sender checks categories at send time (MUST 9).
 */
export async function setNotificationCategory(
  scope: CustomerScope,
  input: { category: MarketingCategory; enabled: boolean },
): Promise<{ changed: boolean; preferences: CategoryPreferences }> {
  return transaction(scope, async (tx) => {
    const current = await readOwnCategoryPreferences(scope, tx);
    if (current[input.category] === input.enabled) return { changed: false, preferences: current };
    await writeOwnCategory(scope, tx, input.category, input.enabled);
    await recordConsentChange(scope, input, tx);
    return { changed: true, preferences: { ...current, [input.category]: input.enabled } };
  });
}
