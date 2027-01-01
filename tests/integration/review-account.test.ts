import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  REVIEW_EMAIL,
  REVIEW_SELLER_EMAIL,
  REVIEW_SELLER_ID,
  REVIEW_SESSION_MAX_MS,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
  REVIEW_USER_IDS,
} from "@/server/auth/review-account";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeShop, makeUser } from "../fixtures/factories";

/**
 * W7 part 1 (C-327, `docs/plans/review-account.md` W3, A1, A5, A9): Google Play's review account, its sealed seller
 * and its made-up shop, created and sealed by migration 0168. Every refusal below is a database trigger, so it holds
 * under every pool whatever the app does.
 */

type Outcome = { code?: string; constraint?: string };

/**
 * Runs one statement as a plain role that holds every table grant and bypasses RLS, so only the seal can refuse it,
 * and always rolls back. `{}` means the statement went through; a refusal by a CHECK, NOT NULL or FK constraint
 * shows as its own code (the seal runs first: it is a BEFORE trigger).
 */
async function probe(q: ReturnType<typeof sql>): Promise<Outcome> {
  const rollback = new Error("probe rollback");
  try {
    await db().transaction(async (tx) => {
      await tx.execute(sql.raw("CREATE ROLE review_seal_probe NOSUPERUSER BYPASSRLS"));
      await tx.execute(sql.raw("GRANT ALL ON ALL TABLES IN SCHEMA public TO review_seal_probe"));
      // As moz_moderation, the only role that inserts reports, may read a report's subject.
      await tx.execute(sql.raw("GRANT moz_moderation TO review_seal_probe"));
      await tx.execute(sql.raw("SET LOCAL ROLE review_seal_probe"));
      await tx.execute(q);
      throw rollback;
    });
  } catch (err) {
    if (err === rollback) return {};
    const e = pgError(err);
    return { code: e.code ?? "THROWN", ...(e.constraint ? { constraint: e.constraint } : {}) };
  }
  return {};
}

const sealed = (table: string): Outcome => ({
  code: "42501",
  constraint: `${table}_review_sealed`,
});
/** Not refused by the seal (it may still fail a constraint that runs after it). */
const notSealed = (o: Outcome) => {
  expect(o.constraint ?? "").not.toMatch(/_review_sealed$/);
};

const count = async (q: ReturnType<typeof sql>) =>
  Number([...(await db().execute<{ n: string }>(q))][0]?.n ?? 0);

beforeEach(async () => {
  await ensureReviewAccount();
});

describe("[P5-13] W7: the review account's fixed rows (0168)", () => {
  it("[P5-13] W7: the review customer, the review seller and the review shop exist with their fixed ids", async () => {
    const users = [
      ...(await db().execute<{ id: string; email: string; email_verified: boolean }>(sql`
        SELECT id, email, email_verified FROM users WHERE id IN (${REVIEW_USER_ID}, ${REVIEW_SELLER_ID})
         ORDER BY id`)),
    ];
    expect(users).toEqual([
      { id: REVIEW_USER_ID, email: REVIEW_EMAIL, email_verified: true },
      { id: REVIEW_SELLER_ID, email: REVIEW_SELLER_EMAIL, email_verified: true },
    ]);
    expect(REVIEW_USER_IDS).toEqual([REVIEW_USER_ID, REVIEW_SELLER_ID]);
    expect(REVIEW_SESSION_MAX_MS).toBe(2 * 60 * 60 * 1000);

    // A5: a complete profile with no personal data (no phone, no birthday), the age questions answered (13+, and 18+ for the number reveal).
    const [profile] = [
      ...(await db().execute<{
        full_name: string;
        phone_enc: string | null;
        declared: boolean;
        adult: boolean;
      }>(sql`
        SELECT full_name, phone_enc, age_declared_at IS NOT NULL AS declared,
               is_adult_confirmed AND adult_confirmed_at IS NOT NULL AS adult
          FROM customer_profiles WHERE user_id = ${REVIEW_USER_ID}`)),
    ];
    expect(profile).toEqual({
      full_name: "Play Reviewer",
      phone_enc: null,
      declared: true,
      adult: true,
    });

    const [shop] = [
      ...(await db().execute<{
        status: string;
        country: string;
        google_place_id: string | null;
      }>(sql`
        SELECT status, country, google_place_id FROM shops WHERE id = ${REVIEW_SHOP_ID}`)),
    ];
    // The Google button gets no place id, the same for every star (LOW list; COMPLIANCE §1).
    expect(shop).toEqual({ status: "active", country: "GB", google_place_id: null });
    expect(
      await count(
        sql`SELECT count(*) AS n FROM loyalty_programs WHERE shop_id = ${REVIEW_SHOP_ID}`,
      ),
    ).toBe(1);
    expect(
      await count(sql`SELECT count(*) AS n FROM memberships WHERE shop_id = ${REVIEW_SHOP_ID}
                        AND user_id = ${REVIEW_USER_ID} AND left_at IS NULL`),
    ).toBe(1);
    // No staff, no plan, no billing (W3, A9).
    expect(
      await count(sql`SELECT (SELECT count(*) FROM shop_staff WHERE shop_id = ${REVIEW_SHOP_ID})
                           + (SELECT count(*) FROM plans WHERE shop_id = ${REVIEW_SHOP_ID}) AS n`),
    ).toBe(0);
    // A1: three sample listings of the review seller; the seller has a profile (its name shows on its listings) and no membership.
    expect(
      await count(sql`SELECT count(*) AS n FROM listings WHERE seller_id = ${REVIEW_SELLER_ID}
                        AND status = 'active'`),
    ).toBe(3);
    expect(
      await count(sql`SELECT (SELECT count(*) FROM customer_profiles WHERE user_id = ${REVIEW_SELLER_ID})
                           + 10 * (SELECT count(*) FROM memberships WHERE user_id = ${REVIEW_SELLER_ID}) AS n`),
    ).toBe(1);
  });

  it("[P5-13] W7: running the ensure function again changes nothing", async () => {
    const before = await count(sql`
      SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM shops)
           + (SELECT count(*) FROM listings) + (SELECT count(*) FROM memberships) AS n`);
    await ensureReviewAccount();
    const after = await count(sql`
      SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM shops)
           + (SELECT count(*) FROM listings) + (SELECT count(*) FROM memberships) AS n`);
    expect(after).toBe(before);
  });

  it("[P5-13] W7: an id or code already taken by someone else stops the function instead of sharing the row", async () => {
    await db().execute(sql`DELETE FROM shops WHERE id = ${REVIEW_SHOP_ID}`);
    const other = await makeShop();
    await db().execute(sql`UPDATE shops SET shop_code = 'PRVWSH' WHERE id = ${other.id}`);
    try {
      await expect(ensureReviewAccount()).rejects.toThrow();
    } finally {
      // The database is emptied between files only: give the code back for the next test's ensure.
      await db().execute(sql`DELETE FROM shops WHERE id = ${other.id}`);
    }
  });
});

describe("[P5-13] W7: the seal on the review users (W3, A5)", () => {
  it("[P5-13] W7: neither can be deleted, renamed, erased or given another email; blocking stays open", async () => {
    for (const id of REVIEW_USER_IDS) {
      expect(await probe(sql`DELETE FROM users WHERE id = ${id}`)).toEqual(sealed("users"));
      expect(await probe(sql`UPDATE users SET email = 'x@example.test' WHERE id = ${id}`)).toEqual(
        sealed("users"),
      );
      expect(await probe(sql`UPDATE users SET name = 'Someone' WHERE id = ${id}`)).toEqual(
        sealed("users"),
      );
      expect(await probe(sql`UPDATE users SET erased_at = now() WHERE id = ${id}`)).toEqual(
        sealed("users"),
      );
      expect(await probe(sql`UPDATE users SET blocked_at = now() WHERE id = ${id}`)).toEqual({});
    }
    expect(
      await probe(sql`UPDATE users SET last_sign_in_at = now() WHERE id = ${REVIEW_USER_ID}`),
    ).toEqual({});
  });

  it("[P5-13] W7: no password, Google account, second factor, passkey, staff, admin or recovery row for either", async () => {
    for (const id of REVIEW_USER_IDS) {
      expect(
        await probe(sql`INSERT INTO accounts (id, account_id, provider_id, user_id, created_at, updated_at)
                        VALUES (gen_random_uuid(), 'g', 'google', ${id}, now(), now())`),
      ).toEqual(sealed("accounts"));
      expect(
        await probe(sql`INSERT INTO two_factors (id, secret, backup_codes, user_id)
                        VALUES (gen_random_uuid(), 's', 'b', ${id})`),
      ).toEqual(sealed("two_factors"));
      expect(
        await probe(sql`INSERT INTO passkeys (id, public_key, user_id, credential_id, counter, device_type, backed_up)
                        VALUES (gen_random_uuid(), 'pk', ${id}, gen_random_uuid()::text, 0, 'singleDevice', false)`),
      ).toEqual(sealed("passkeys"));
      expect(
        await probe(sql`INSERT INTO admin_members (user_id, role) VALUES (${id}, 'support')`),
      ).toEqual(sealed("admin_members"));
      expect(
        await probe(sql`INSERT INTO account_recoveries (id, user_id, new_email_key, new_email_masked, opened_by)
                        VALUES (gen_random_uuid(), ${id}, 'k', 'm', gen_random_uuid())`),
      ).toEqual(sealed("account_recoveries"));
    }
  });

  it("[P5-13] W7: only the review customer may have a session; a deletion request is refused, an export isn't", async () => {
    const session = (userId: string) =>
      probe(sql`INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
                VALUES (${newId()}, ${newId()}, ${userId}, now() + interval '1 hour', now(), now())`);
    expect(await session(REVIEW_SELLER_ID)).toEqual(sealed("sessions"));
    expect(await session(REVIEW_USER_ID)).toEqual({});
    const request = (kind: string, userId: string) =>
      probe(sql`INSERT INTO data_requests (id, user_id, kind, source, due_at)
                VALUES (${newId()}, ${userId}, ${kind}::data_request_kind, 'self', now() + interval '30 days')`);
    expect(await request("deletion", REVIEW_USER_ID)).toEqual(sealed("data_requests"));
    expect(await request("deletion", REVIEW_SELLER_ID)).toEqual(sealed("data_requests"));
    notSealed(await request("export", REVIEW_USER_ID));
  });

  it("[P5-13] W7: the profile can't be edited or removed, only its sound and motion settings; the seller gets none", async () => {
    const id = REVIEW_USER_ID;
    expect(
      await probe(sql`UPDATE customer_profiles SET full_name = 'Real Name' WHERE user_id = ${id}`),
    ).toEqual(sealed("customer_profiles"));
    expect(
      await probe(
        sql`UPDATE customer_profiles SET is_adult_confirmed = NOT is_adult_confirmed WHERE user_id = ${id}`,
      ),
    ).toEqual(sealed("customer_profiles"));
    expect(
      await probe(
        sql`UPDATE customer_profiles SET birthday_day = 1, birthday_month = 1 WHERE user_id = ${id}`,
      ),
    ).toEqual(sealed("customer_profiles"));
    expect(await probe(sql`DELETE FROM customer_profiles WHERE user_id = ${id}`)).toEqual(
      sealed("customer_profiles"),
    );
    expect(
      await probe(
        sql`UPDATE customer_profiles SET sound_on = false, reduce_motion = true WHERE user_id = ${id}`,
      ),
    ).toEqual({});
    expect(
      await probe(sql`INSERT INTO customer_profiles (user_id, full_name, member_id)
                      VALUES (${REVIEW_SELLER_ID}, 'Seller', 'PRVW23')`),
    ).toEqual(sealed("customer_profiles"));
  });

  it("[P5-13] W7: the review customer belongs to the review shop only, and nobody else does", async () => {
    const shop = await makeShop();
    const other = await makeUser({ name: "Other customer" });
    const join = (userId: string, shopId: string) =>
      probe(
        sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${newId()}, ${userId}, ${shopId})`,
      );
    expect(await join(REVIEW_USER_ID, shop.id)).toEqual(sealed("memberships"));
    expect(await join(other.id, REVIEW_SHOP_ID)).toEqual(sealed("memberships"));
    expect(await join(REVIEW_SELLER_ID, shop.id)).toEqual(sealed("memberships"));
    expect(await join(other.id, shop.id)).toEqual({});
    expect(
      await probe(sql`UPDATE memberships SET shop_id = ${shop.id}
                       WHERE user_id = ${REVIEW_USER_ID} AND shop_id = ${REVIEW_SHOP_ID}`),
    ).toEqual(sealed("memberships"));
  });
});

describe("[P5-13] W7: the seal on the review shop (W3, A9)", () => {
  it("[P5-13] W7: its status, country, codes and existence can't change; its description can", async () => {
    const id = REVIEW_SHOP_ID;
    expect(await probe(sql`UPDATE shops SET status = 'suspended' WHERE id = ${id}`)).toEqual(
      sealed("shops"),
    );
    expect(await probe(sql`UPDATE shops SET country = 'IN' WHERE id = ${id}`)).toEqual(
      sealed("shops"),
    );
    expect(await probe(sql`UPDATE shops SET slug = 'taken-over' WHERE id = ${id}`)).toEqual(
      sealed("shops"),
    );
    expect(await probe(sql`DELETE FROM shops WHERE id = ${id}`)).toEqual(sealed("shops"));
    expect(await probe(sql`UPDATE shops SET description = 'New text' WHERE id = ${id}`)).toEqual(
      {},
    );
  });

  it("[P5-13] W7: no staff, invite, plan, payment, tax number, featured slot, referral code or tag batch for it", async () => {
    const s = REVIEW_SHOP_ID;
    const cases: [string, ReturnType<typeof sql>][] = [
      [
        "shop_staff",
        sql`INSERT INTO shop_staff (id, shop_id, user_id, role) VALUES (${newId()}, ${s}, ${newId()}, 'owner')`,
      ],
      [
        "staff_invites",
        sql`INSERT INTO staff_invites (id, shop_id, email, role, token_hash, expires_at)
            VALUES (${newId()}, ${s}, 'a@example.test', 'staff', 'h', now() + interval '1 day')`,
      ],
      [
        "plans",
        sql`INSERT INTO plans (shop_id, type, starts_on) VALUES (${s}, 'monthly', current_date)`,
      ],
      [
        "payments",
        sql`INSERT INTO payments (id, shop_id, kind, amount_pence, method, paid_on, period_start, recorded_by)
            VALUES (${newId()}, ${s}, 'plan', 100, 'bank', current_date, current_date, ${newId()})`,
      ],
      [
        "shop_tax_numbers",
        sql`INSERT INTO shop_tax_numbers (shop_id, tax_number) VALUES (${s}, 'GB1')`,
      ],
      [
        "featured_slots",
        sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
            VALUES (${newId()}, ${s}, now(), now() + interval '1 day')`,
      ],
      [
        "referral_codes",
        sql`INSERT INTO referral_codes (id, shop_id, membership_id, code) VALUES (${newId()}, ${s}, ${newId()}, 'c')`,
      ],
    ];
    for (const [table, q] of cases) expect([table, await probe(q)]).toEqual([table, sealed(table)]);

    const other = await makeShop();
    expect(
      await probe(sql`INSERT INTO nfc_tag_batches (id, shop_ids, tags_per_shop)
                      VALUES (${newId()}, ARRAY[${other.id}::uuid, ${s}::uuid], 1)`),
    ).toEqual(sealed("nfc_tag_batches"));
    // Another shop is untouched by the seal.
    notSealed(
      await probe(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
                      VALUES (${newId()}, ${other.id}, now(), now() + interval '1 day')`),
    );
    notSealed(
      await probe(sql`INSERT INTO nfc_tag_batches (id, shop_ids, tags_per_shop)
                      VALUES (${newId()}, ARRAY[${other.id}::uuid], 1)`),
    );
  });
});

describe("[P5-13] W7: the Market walls between the review users and everyone else (A1)", () => {
  async function aListingOf(sellerId: string): Promise<string> {
    const [row] = [
      ...(await db().execute<{ id: string }>(sql`
        SELECT id FROM listings WHERE seller_id = ${sellerId} ORDER BY created_at LIMIT 1`)),
    ];
    if (row) return row.id;
    throw new Error("no listing");
  }

  it("[P5-13] W7: the review seller gets no new listing, and no listing moves to or from a review user", async () => {
    const other = await makeUser({ name: "Other seller" });
    const insert = (sellerId: string) =>
      probe(sql`INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
                                      seller_type, expires_at)
                VALUES (${newId()}, ${sellerId}, 'active', 'Lamp', 'A lamp', 100, 'other', 'Testbury', 'private',
                        now() + interval '30 days')`);
    expect(await insert(REVIEW_SELLER_ID)).toEqual(sealed("listings"));
    notSealed(await insert(REVIEW_USER_ID));
    notSealed(await insert(other.id));
    const sample = await aListingOf(REVIEW_SELLER_ID);
    expect(
      await probe(sql`UPDATE listings SET seller_id = ${other.id} WHERE id = ${sample}`),
    ).toEqual(sealed("listings"));
  });

  it("[P5-13] W7: reveals and blocks stay between the review customer and the review seller", async () => {
    const other = await makeUser({ name: "Other customer" });
    const sample = await aListingOf(REVIEW_SELLER_ID);
    const reveal = (listingId: string, viewer: string, seller: string) =>
      probe(sql`INSERT INTO listing_reveals (id, listing_id, viewer_id, seller_id, reveal_day)
                VALUES (${newId()}, ${listingId}, ${viewer}, ${seller}, current_date)`);
    expect(await reveal(sample, other.id, REVIEW_SELLER_ID)).toEqual(sealed("listing_reveals"));
    expect(await reveal(newId(), REVIEW_USER_ID, other.id)).toEqual(sealed("listing_reveals"));
    notSealed(await reveal(sample, REVIEW_USER_ID, REVIEW_SELLER_ID));

    const block = (blocker: string, blocked: string) =>
      probe(sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${blocker}, ${blocked})`);
    expect(await block(REVIEW_USER_ID, other.id)).toEqual(sealed("user_blocks"));
    expect(await block(other.id, REVIEW_SELLER_ID)).toEqual(sealed("user_blocks"));
    expect(await block(other.id, REVIEW_USER_ID)).toEqual(sealed("user_blocks"));
    expect(await block(REVIEW_SELLER_ID, REVIEW_USER_ID)).toEqual(sealed("user_blocks"));
    notSealed(await block(REVIEW_USER_ID, REVIEW_SELLER_ID));
  });

  it("[P5-13] W7: reports stay between the review customer and the review users' listings", async () => {
    const other = await makeUser({ name: "Other customer" });
    const item = async (subject: string) => {
      const id = newId();
      await db().execute(sql`
        INSERT INTO moderation_items (id, kind, target_id, subject_user_id, source, sla_due_at)
        VALUES (${id}, 'listing', ${newId()}, ${subject}, 'report', now() + interval '1 day')`);
      return id;
    };
    const review = await item(REVIEW_SELLER_ID);
    const real = await item(other.id);
    const report = (itemId: string, reporter: string) =>
      probe(sql`INSERT INTO moderation_reports (id, item_id, reporter_id, reason)
                VALUES (${newId()}, ${itemId}, ${reporter}, (enum_range(NULL::moderation_report_reason))[1])`);
    expect(await report(real, REVIEW_USER_ID)).toEqual(sealed("moderation_reports"));
    expect(await report(review, other.id)).toEqual(sealed("moderation_reports"));
    notSealed(await report(review, REVIEW_USER_ID));
    notSealed(await report(real, other.id));
  });

  it("[P5-13] W7: a report can lose its reporter under the tables' owner (deleting a user), never gain one", async () => {
    // On staging and production the FK's SET NULL runs as moz_owner, not a superuser and not moz_moderation.
    const reporter = await makeUser({ name: "Reporter" });
    const other = await makeUser({ name: "Other customer" });
    const [item, report] = [newId(), newId()];
    await db().execute(sql`
      INSERT INTO moderation_items (id, kind, target_id, subject_user_id, source, sla_due_at)
      VALUES (${item}, 'listing', ${newId()}, ${other.id}, 'report', now() + interval '1 day')`);
    await db().execute(sql`
      INSERT INTO moderation_reports (id, item_id, reporter_id, reason)
      VALUES (${report}, ${item}, ${reporter.id}, (enum_range(NULL::moderation_report_reason))[1])`);
    const asPlainRole = async (q: ReturnType<typeof sql>): Promise<string> => {
      const rollback = new Error("rollback");
      try {
        await db().transaction(async (tx) => {
          await tx.execute(sql.raw("CREATE ROLE review_owner_probe NOSUPERUSER BYPASSRLS"));
          await tx.execute(
            sql.raw("GRANT ALL ON ALL TABLES IN SCHEMA public TO review_owner_probe"),
          );
          await tx.execute(sql.raw("SET LOCAL ROLE review_owner_probe"));
          await tx.execute(q);
          throw rollback;
        });
      } catch (err) {
        return err === rollback ? "ok" : (pgError(err).code ?? "THROWN");
      }
      return "committed";
    };
    expect(
      await asPlainRole(sql`UPDATE moderation_reports SET reporter_id = NULL WHERE id = ${report}`),
    ).toBe("ok");
    expect(
      await asPlainRole(
        sql`UPDATE moderation_reports SET reporter_id = ${REVIEW_USER_ID} WHERE id = ${report}`,
      ),
    ).toBe("42501");
  });
});
