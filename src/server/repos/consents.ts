import "server-only";
import { createHash } from "node:crypto";
import { MARKETING_CONSENT_VERSION, marketingConsentText } from "@/lib/marketing-consent";
import {
  categoryConsentText,
  type MarketingCategory,
  NOTIFICATION_CATEGORY_CONSENT_VERSION,
} from "@/lib/notification-preferences";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { marketingConsents, notificationCategoryConsents } from "@/server/db/schema";
import { withScope } from "./_base";

export type ConsentSource = (typeof marketingConsents.$inferInsert)["source"];

export type MembershipConsentChange = {
  membershipId: string;
  shopId: string;
  optedIn: boolean;
  source: ConsentSource;
  shopName: string;
};

/** P3-07 (MUST 15): a global marketing category turned on or off (`notification_preferences`). */
export type CategoryConsentChange = { category: MarketingCategory; enabled: boolean };

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The one way a marketing consent answer is recorded (COMPLIANCE §3: who, when, how, wording version). Must run
 * in the same transaction as the write it records: a shop's opt-in (`memberships.marketing_opt_in`; the deferred
 * trigger from 0020 refuses the commit otherwise; `user_id`, `shop_id` and `created_at` are filled by the database
 * from the membership) or, from P3-07, a global category (`notification_preferences`; the deferred trigger from 0099).
 */
export async function recordConsentChange(
  scope: CustomerScope,
  input: MembershipConsentChange | CategoryConsentChange,
  tx: Transaction,
): Promise<void> {
  if ("category" in input) {
    await withScope(
      scope,
      (q) =>
        q.insert(notificationCategoryConsents).values({
          userId: scope.userId,
          category: input.category,
          enabled: input.enabled,
          wordingVersion: NOTIFICATION_CATEGORY_CONSENT_VERSION,
          wordingHash: sha256(categoryConsentText(input.category)),
          actorId: scope.userId,
        }),
      tx,
    );
    return;
  }
  const wordingHash = sha256(marketingConsentText(input.shopName));
  await withScope(
    scope,
    (q) =>
      q.insert(marketingConsents).values({
        membershipId: input.membershipId,
        // The BEFORE INSERT trigger overwrites both from the membership (they can't disagree with it).
        userId: scope.userId,
        shopId: input.shopId,
        optedIn: input.optedIn,
        source: input.source,
        wordingVersion: MARKETING_CONSENT_VERSION,
        wordingHash,
        actorId: scope.userId,
      }),
    tx,
  );
}
