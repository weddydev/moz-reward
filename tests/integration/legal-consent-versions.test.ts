import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  CONSENT_RECORD_KINDS,
  type ConsentRecordKind,
  currentConsentVersions,
  resolveConsentVersion,
} from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { applications, marketingConsents, notificationCategoryConsents } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { TURNSTILE_BYPASS_TOKEN } from "@/server/security/turnstile";
import { setShopMarketing } from "@/server/services/membership";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import { submitApplication } from "@/server/services/registration";
import { makeMembership, makeShop, makeUser } from "@/server/testing/factories";
import { testEmail } from "../fixtures/auth";

/**
 * P5-05 criterion "Consent versions": every stored consent record names a wording version that exists in the
 * registry (`src/lib/consent-versions.ts`, tied to the legal content registry for the Shop Terms). Each record is
 * written through the code path that writes it in the app (the shared test database also holds hand-made fixture
 * rows, so the check reads only the rows these writes made). The analytics choice is a cookie, not a row: its
 * version is checked by the unit test.
 */
describe("[P5-05] stored consent records name registered wording versions", () => {
  it("marketing opt-in, notification category and Shop Terms records each carry a known version", async () => {
    const [user, shop] = await Promise.all([makeUser(), makeShop({ status: "active" })]);
    const membership = await makeMembership(user.id, shop.id, { marketingOptIn: false });
    const customer = mintCustomerScope({ userId: user.id });
    await transaction(customer, (tx) => setShopMarketing(customer, shop.id, true, tx));
    await setNotificationCategory(customer, { category: "offers", enabled: false });

    const email = testEmail("consent-versions");
    await submitApplication(
      {
        submissionId: newId(),
        termsVersion: currentConsentVersions()["shop-terms"] ?? "",
        businessName: "Version Café",
        tradingName: "",
        category: "cafe",
        ownerName: "Aisha Khan",
        email,
        phone: "07911 123456",
        addressLine1: "123 Camden High St",
        addressLine2: "",
        town: "London",
        postcode: "nw1 7jr",
        pin: null,
        googleBusinessLink: "",
        companiesHouseNumber: "",
        plan: "monthly",
        termsAccepted: true,
      },
      { ip: "198.51.100.251", turnstileToken: TURNSTILE_BYPASS_TOKEN },
    );

    const stored: Array<[ConsentRecordKind, string | null]> = [
      ...(
        await db()
          .select({ v: marketingConsents.wordingVersion })
          .from(marketingConsents)
          // The factory's own fixture row says "test"; the app's write is the `settings` one.
          .where(
            and(
              eq(marketingConsents.membershipId, membership.id),
              eq(marketingConsents.source, "settings"),
            ),
          )
      ).map(({ v }): [ConsentRecordKind, string] => ["marketing", v]),
      ...(
        await db()
          .select({ v: notificationCategoryConsents.wordingVersion })
          .from(notificationCategoryConsents)
          .where(eq(notificationCategoryConsents.userId, user.id))
      ).map(({ v }): [ConsentRecordKind, string] => ["notification-category", v]),
      ...(
        await db()
          .select({ v: applications.termsVersion })
          .from(applications)
          .where(eq(applications.email, email))
      ).map(({ v }): [ConsentRecordKind, string | null] => ["shop-terms", v]),
    ];
    expect([...new Set(stored.map(([kind]) => kind))].sort()).toEqual([
      "marketing",
      "notification-category",
      "shop-terms",
    ]);
    for (const [kind, version] of stored) {
      expect(resolveConsentVersion(kind, version), `${kind} ${String(version)}`).toEqual({
        label: version,
        known: true,
      });
    }
  });

  it("every version the app writes today is registered, and the columns can hold it (1–32 characters)", async () => {
    const current = currentConsentVersions();
    for (const kind of CONSENT_RECORD_KINDS) {
      const version = current[kind];
      expect(version, kind).not.toBeNull();
      expect(resolveConsentVersion(kind, version).known, kind).toBe(true);
    }
    // The database's own rule on each stored version column (CHECK constraints), read from the catalogue.
    const checks = await db().execute<{ name: string; def: string }>(sql`
      SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname IN ('marketing_consents_wording_version', 'notification_category_consents_wording',
                         'applications_terms_version_length')
       ORDER BY conname`);
    expect(checks.map((r) => r.name)).toEqual([
      "applications_terms_version_length",
      "marketing_consents_wording_version",
      "notification_category_consents_wording",
    ]);
    for (const r of checks) expect(r.def, r.name).toMatch(/>= 1\b.*<= 32\b/);
  });
});
