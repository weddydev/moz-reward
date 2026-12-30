import { and, eq, type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopCode } from "@/lib/brand";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { newId } from "@/lib/id";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { runMigrations } from "@/server/db/migrate";
import { auditLogs, contentSettings, featureFlags, shops, users } from "@/server/db/schema";
import { runSeed, seedStagingReviewHelp } from "@/server/db/seed";
import { makeMembership, makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/** Postgres error code from a Drizzle-wrapped driver error. */
async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function rows<T>(query: SQL): Promise<T[]> {
  return (await db().execute(query)) as unknown as T[];
}

describe("[P0-03] migrations", () => {
  it("re-running the migrations on a migrated database is a no-op", async () => {
    const count = sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    const [before] = await rows<{ n: number }>(count);
    await runMigrations(process.env.DATABASE_URL_MIGRATIONS ?? "");
    const [after] = await rows<{ n: number }>(count);
    expect(after?.n).toBe(before?.n);
    expect(after?.n).toBeGreaterThanOrEqual(4);
  });
});

describe("[P0-03] updated_at trigger", () => {
  it("is attached to every table that has an updated_at column", async () => {
    const missing = await rows<{ table_name: string }>(sql`
      SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'updated_at' AND t.table_type = 'BASE TABLE'
        AND NOT EXISTS (
          SELECT 1 FROM pg_trigger tg JOIN pg_proc p ON p.oid = tg.tgfoid
          WHERE tg.tgrelid = format('%I', c.table_name)::regclass AND p.proname = 'set_updated_at'
        )`);
    expect(missing.map((m) => m.table_name)).toEqual([]);
  });

  it("moves updated_at forward on a raw SQL update that does not set it", async () => {
    const shop = await makeShop();
    await db().execute(sql`ALTER TABLE shops DISABLE TRIGGER shops_set_updated_at`);
    await db().execute(
      sql`UPDATE shops SET updated_at = now() - interval '1 day' WHERE id = ${shop.id}`,
    );
    await db().execute(sql`ALTER TABLE shops ENABLE TRIGGER shops_set_updated_at`);
    await db().execute(sql`UPDATE shops SET name = 'Renamed' WHERE id = ${shop.id}`);
    const [row] = await db()
      .select({ updatedAt: shops.updatedAt })
      .from(shops)
      .where(eq(shops.id, shop.id));
    expect(Date.now() - (row?.updatedAt.getTime() ?? 0)).toBeLessThan(60_000);
  });
});

describe("[P0-03] append-only tables", () => {
  it("every reject_mutation table blocks row changes and TRUNCATE", async () => {
    const tables = await rows<{ rel: string; truncate: boolean[] }>(sql`
      SELECT tg.tgrelid::regclass::text AS rel, array_agg((tg.tgtype & 32) = 32) AS truncate
      FROM pg_trigger tg JOIN pg_proc p ON p.oid = tg.tgfoid
      WHERE p.proname = 'reject_mutation' GROUP BY 1`);
    expect(tables.map((t) => t.rel)).toContain("audit_logs");
    for (const t of tables) expect(new Set(t.truncate)).toEqual(new Set([true, false]));
  });

  it("rejects TRUNCATE on audit_logs at the database level", async () => {
    await db()
      .insert(auditLogs)
      .values({ actorRole: "system", action: "test.truncate", entity: "test" });
    expect(await pgCode(() => db().execute(sql`TRUNCATE audit_logs`))).toBe("23001");
  });
});

describe("[P0-03] app role moz_app (least privilege)", () => {
  /**
   * P0-20: moz_app's exact grants per table (RLS policies then filter rows). Every table is listed, so a new
   * table makes this fail until its grants are decided. I/S/U/D = INSERT/SELECT/UPDATE/DELETE.
   */
  const MOZ_APP_GRANTS: Record<string, string> = {
    users: "S", // own row; UPDATE (name, image) by column grant; created and deleted by the identity layer / erasure job
    sessions: "D", // own devices (SELECT by column grant, never the token), sign out
    passkeys: "SD",
    accounts: "", // password hashes and OAuth tokens: identity layer only
    verifications: "",
    two_factors: "",
    customer_profiles: "ISUD",
    shops: "ISU", // no DELETE: shops close by status
    shop_staff: "S", // P2-04: rows only from the invite accept definer; UPDATE by column grant (role, active, limit, phone permission)
    admin_members: "S", // P2-15: rows only from admin_invite_accept; UPDATE (role, active) by column grant (guard)
    memberships: "ISU", // no DELETE: a member leaves (left_at)
    audit_logs: "IS", // append-only
    audit_export_batches: "", // P5-07: the worker appends and reads (export), moz_partitions reads (drop)
    feature_flags: "ISUD",
    content_settings: "ISUD",
    outbox: "I", // C-29: INSERT only
    failed_jobs: "",
    job_heartbeats: "",
    ops_snapshot: "S", // P0-13: admin owner reads the health snapshot (RLS); the worker writes it
    shop_hours: "ISUD", // P1-01: the owner edits hours (RLS: owner / admin owner+support)
    shop_closures: "ISUD", // P1-01: the owner adds and removes closure days (same RLS)
    nfc_tags: "ISU", // P1-01: no DELETE, tags are history (replaced, never removed)
    marketing_consents: "IS", // P1-04: append-only consent history (RLS: own insert/read, shop + admin read)
    loyalty_programs: "IS", // P1-05: immutable versions (RLS: team + admin read, owner inserts as themself)
    notifications: "IS", // P1-10: partitioned parent; UPDATE (read_at) by column grant; partitions have no grants
    point_requests: "IS", // P1-11: member inserts/reads own, team reads; UPDATE by column grant (guard: member cancel; P1-12 team decisions)
    ledger_entries: "IS", // P1-12: append-only; team inserts earn/bonus/reversal under the guard; never UPDATE/DELETE
    rewards: "IS", // P1-12: unlocked by the approval (guard); P1-16: UPDATE (redeemed_at) by column grant, beside a confirm
    receipts: "IS", // P1-12: written once by the approval; pdf_key by the worker only
    shop_receipt_counters: "IS", // P1-12: UPDATE (last_number) by column grant, +1 only (guard)
    fraud_flags: "S", // P1-12: the worker writes; P4-08: owner/support/moderator read, resolve by column grant (guard)
    points_expiry_warnings: "S", // P1-13: admins read (RLS); only the worker writes
    plan_reminders: "S", // P2-10: admins read (RLS); only the worker writes
    integrity_issues: "S", // P1-17: admins read (RLS); only the worker writes
    redemption_codes: "IS", // P1-16: member inserts (guard); UPDATE by column grant (member void, team confirm); no DELETE
    member_notes: "ISUD", // P2-03: the shop's active team writes one note per member (RLS: author = caller)
    phone_reveals: "", // P2-03: append-only log, written only by the reveal definer (moz_rls_phone)
    customer_exports: "ISU", // P2-03: owners request (pending only, guard) and stamp a download; the worker runs the job
    account_blocks: "S", // P2-13: admin owner/support read (RLS); written only by the block definers (moz_account_block)
    data_requests: "I", // P2-13: SELECT by column grant (no file key, link hash or requester); an admin owner/support or the customer opens one (pending only, guard); the worker runs it
    account_recoveries: "", // P2-13: admin owner/support + the customer read state columns (column grant); written only by the recovery definers and the worker
    password_resets: "", // P5-14: emailed password links; only the password_reset_* definers (moz_admin_2fa_reset), the worker purges
    erasure_notices: "", // P2-13: an erased account's old address until its confirmation is sent; the erasure definer writes, the worker reads and deletes
    admin_invites: "ISU", // P2-15: an admin owner invites (`join`, guard), re-sends and revokes; nobody deletes one
    staff_invites: "ISU", // P2-04: the shop's owner invites, re-sends and revokes (guard); nobody deletes one
    top_spender_snapshots: "", // P2-03: nightly top-spender ids; read only inside the directory definers (moz_rls), written by the worker
    uploads: "ISU", // P2-05: the team issues, submits and attaches (0044 guard); the worker processes and sweeps; nobody deletes
    shop_gallery: "SD", // P2-05: the owner reads and removes gallery photos; the images job adds them (worker)
    admin_tasks: "IS", // P2-06: owners open NFC replacement tasks (guard); admins close them by column grant; nobody deletes
    applications: "S", // P2-08: the public /join page INSERTs the form's columns only (column grant); P2-09: admin owner/support/finance read (RLS), decide by column grant
    application_notes: "S", // P2-09: admin owner/support/finance read; INSERT by column grant; append-only
    plans: "S", // P2-09: admin owner/finance + the shop's team read; INSERT and UPDATE (expires_on) by column grant
    payments: "S", // P2-09: admin owner/finance read; INSERT by column grant; append-only
    invoices: "S", // P2-09: admin owner/finance + the shop's owner read; INSERT by column grant; legal columns immutable
    invoice_counter: "S", // P2-09: gap-free number, INSERT/UPDATE (last) by column grant inside the issuing transaction
    credit_notes: "S", // P2-12 (C-133): admin owner/finance read; INSERT by column grant; append-only, the worker sets the PDF once
    credit_note_counter: "S", // P2-12: gap-free per UK year, INSERT (year, last) / UPDATE (last) by column grant inside the issue
    invoice_settings: "S", // P2-09 (H2): admin owner/finance read; the owner writes by column grant
    plan_prices: "", // IC-5: everyone reads (column grant, never who saved it); the admin owner updates by column grant (RLS)
    shop_tax_numbers: "SD", // IC-5: the shop owner and admin owner/finance (RLS); written by column grant; the worker deletes an archived shop's (0167)
    admin_view_sessions: "IS", // P2-12 view as shop: an admin owner/support opens their own (RLS + guard); end columns only
    shop_suspensions: "IS", // P2-12: admin owner/support open one (RLS + guard); restore columns by the definer only
    nfc_tag_batches: "IS", // P2-14: admin owner/support create (generating only) and mark ready by column grant + guard; append-only
    offers: "ISD", // P3-04: the owner or staff with can_manage_offers create (guard) and delete drafts; UPDATE by column grant (guard); team + view-as read
    featured_slots: "S", // P3-05: visitors and customers read; P3-13 adds the admin writes
    offer_claims: "IS", // P3-06: the customer claims (definer guard); UPDATE (confirmed_at, confirmed_by) by column grant, beside a confirm
    private_offers: "S", // P3-06: the recipient reads their own; UPDATE (status, decided_at) by column grant; the worker sends
    feedback: "IS", // P3-01: the customer writes and reads their own; nobody changes or deletes it
    feedback_replies: "I", // P3-03: the team replies once; SELECT by column grant (not who wrote it); nobody changes or deletes it
    private_offer_flags: "S", // P3-01: admin owner and moderator read; the worker writes
    private_offer_targets: "I", // P3-06: what the team asked to send; read by the worker only
    saved_offers: "ISD", // P3-05: the customer's own bookmarks (RLS); never updated
    job_cursors: "", // P2-C close (M4): the worker's scan bookmark; moz_app has no grants (worker-only, RLS forced)
    suggestions: "S", // P3-10: team + view-as read; the owner decides by column grant (guard); only the jobs insert
    suggestion_settings: "IS", // P3-10: team + view-as read; the owner inserts and updates by column grant
    monthly_recaps: "S", // P3-12: the customer reads their own (RLS); only the recap job inserts; nobody updates one
    push_subscriptions: "SD", // P3-07: the customer's own devices (RLS); INSERT and re-bind UPDATE by column grant; a move only by push_subscription_move
    push_deliveries: "", // P3-07: worker-only send records (RLS forced)
    marketing_push_ledger: "", // P3-07: worker-only marketing push cap ledger (RLS forced)
    weekly_owner_emails: "", // P3-12: worker-only weekly owner email send records (RLS forced)
    notification_preferences: "S", // P3-07: the customer's own categories; INSERT/UPDATE by column grant, each with a consent record (deferred trigger)
    notification_category_consents: "S", // P3-07: append-only consent records; INSERT by column grant
    announcements: "IS", // P3-08: team + view-as read; the owner inserts; cancel by column grant (guard)
    shop_notices: "ISD", // P3-08: the cap ledger; the owner (or an offer manager) takes a slot; deletes a cancelled announcement's or a scheduled offer notice's (RLS)
    offer_notices: "ISD", // P3-08 step B: an offer manager writes one at publish; deletes a scheduled one (moved start, ended early)
    happy_hour_notices: "S", // P3-09: the team reads its shop's start notices (RLS); only the worker writes
    referral_settings: "IS", // P3-11: team, view-as and current members read; the owner inserts and updates by column grant
    referral_codes: "IS", // P3-11: the member creates and reads their own code; never changed; erasure deletes it
    referrals: "S", // P3-11: team and both members read; only referral_attribute inserts; the approval closes one by column grant (guard)
    game_platform_settings: "S", // P4-07: every signed-in scope reads the single row; an admin owner updates by column grant
    game_reward_settings: "S", // P4-07: team, members and admins read; the owner inserts and updates by column grant
    game_profiles: "S", // P4-07: the customer's own row; INSERT (user_id, board_opt_in) and UPDATE (board_opt_in) by column grant
    game_sessions: "S", // P4-07: own rows + admin read; INSERT (user_id, shop_id, eligible) and the result columns by column grant (guard)
    listings: "I", // P4-01: SELECT and UPDATE by column grant (never the sealed phone); no DELETE (soft delete)
    listing_photos: "ISD", // P4-01: UPDATE (position) by column grant; the photo guard pins the seller's own upload
    listing_reveals: "", // P4-01; P4-03 (§9 MUST 3): no web read or write; only listing_reveal (moz_reveal) writes it
    user_blocks: "ISD", // P4-01: own blocks (≤ 500); read both ways only through app_blocked_between
    marketplace_sellers: "IS", // P4-01: own row at 0 posted; only listing_admit raises listings_posted
    age_refusals: "SD", // P4-03: own read; admin owner/support read and clear; only customer_confirm_adult (moz_age) writes
    fraud_award_events: "", // P4-08: the award rules' replay marker; worker only (RLS forced)
    fraud_shop_award_days: "", // P4-08: rule 1's aggregate; worker only
    fraud_customer_days: "", // P4-08: rule 2's aggregate; worker only
    fraud_staff_customer_weeks: "", // P4-08: rule 3's aggregate; worker only
    fraud_cursors: "", // P4-08 S8: the device sweep's bookmark; worker only
    device_signals: "", // P4-08 C-102: written by device_signal_record*, read as counts by worker definers only
    moderation_items: "S", // P4-04: admin owner/moderator read; only the moz_moderation definers and triggers write
    moderation_reports: "S", // P4-04: admin read + the reporter's own; only moderation_report writes
    moderation_actions: "S", // P4-04: admin read; append-only (guard), written by the decision definers
    moderation_appeals: "S", // P4-04: admin read + the seller's own; only moderation_appeal writes
    seller_strikes: "S", // P4-04: admin read + own; only the decision definers write
    marketplace_suspensions: "S", // P4-04: admin read + own; only the decision definers write
    moderation_snapshots: "S", // P4-04: admin read; written at a removal, kept 2 years
    broadcasts: "S", // P4-09: admin owner + delivered shops read; INSERT and cancel by column grant (status guard)
    broadcast_shops: "S", // P4-09: admin owner + the shop read; only the send job writes
    data_complaints: "", // P5-01 (C-314): INSERT/SELECT/UPDATE by column grant only (customer files, own read; admin owner/support handle); no DELETE
  };

  it("has exactly the reviewed grants per table, never TRUNCATE", async () => {
    type Priv = {
      rel: string;
      ins: boolean;
      sel: boolean;
      upd: boolean;
      del: boolean;
      trunc: boolean;
    };
    const privs = await rows<Priv>(sql`
      SELECT c.relname AS rel,
        has_table_privilege('moz_app', c.oid, 'INSERT') AS ins,
        has_table_privilege('moz_app', c.oid, 'SELECT') AS sel,
        has_table_privilege('moz_app', c.oid, 'UPDATE') AS upd,
        has_table_privilege('moz_app', c.oid, 'DELETE') AS del,
        has_table_privilege('moz_app', c.oid, 'TRUNCATE') AS trunc
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND c.relname <> 'spatial_ref_sys'`);
    const actual = Object.fromEntries(
      privs.map((p) => [
        p.rel,
        `${p.ins ? "I" : ""}${p.sel ? "S" : ""}${p.upd ? "U" : ""}${p.del ? "D" : ""}${p.trunc ? "T" : ""}`,
      ]),
    );
    expect(actual).toEqual(MOZ_APP_GRANTS);
  });

  it("cannot rewrite audit history even before the trigger fires (permission denied)", async () => {
    const code = await pgCode(() =>
      db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE moz_app`);
        await tx.execute(sql`UPDATE audit_logs SET action = 'tampered'`);
      }),
    );
    expect(code).toBe("42501");
  });

  it("appends audit rows under a scope; global config writes need an admin (P0-20)", async () => {
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE moz_app`);
      await tx.execute(sql`SELECT set_config('app.scope', 'public', true)`);
      await tx.execute(
        sql`INSERT INTO audit_logs (id, actor_role, action, entity) VALUES (${newId()}, 'system', 'test.role', 'test')`,
      );
    });
    const code = await pgCode(() =>
      db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE moz_app`);
        await tx.execute(
          sql`INSERT INTO content_settings (key, value) VALUES ('role_probe', '[]'::jsonb)`,
        );
      }),
    );
    expect(code).toBe("42501");
  });

  it("gets DML on tables created by later migrations automatically (default privileges)", async () => {
    let granted: boolean | undefined;
    const code = await pgCode(() =>
      db().transaction(async (tx) => {
        await tx.execute(sql`CREATE TABLE zz_future_table (id int)`);
        const [p] = (await tx.execute(
          sql`SELECT has_table_privilege('moz_app', 'zz_future_table', 'INSERT') AS ins`,
        )) as unknown as { ins: boolean }[];
        granted = p?.ins;
        throw Object.assign(new Error("rollback"), { code: "ROLLBACK_OK" });
      }),
    );
    expect(code).toBe("ROLLBACK_OK");
    expect(granted).toBe(true);
  });
});

describe("[P0-03] constraints in the database", () => {
  it("one membership per user and shop", async () => {
    const [user, shop] = await Promise.all([makeUser(), makeShop()]);
    await makeMembership(user.id, shop.id);
    expect(await pgCode(() => makeMembership(user.id, shop.id))).toBe("23505");
  });

  it("one staff row per user and shop", async () => {
    const [user, shop] = await Promise.all([makeUser(), makeShop()]);
    await makeStaff(shop.id, user.id);
    expect(await pgCode(() => makeStaff(shop.id, user.id, "owner"))).toBe("23505");
  });

  it("emails are unique regardless of case", async () => {
    const u = await makeUser();
    expect(await pgCode(() => makeUser({ email: u.email.toUpperCase() }))).toBe("23505");
  });

  it("shop codes are unique and must use the code alphabet", async () => {
    const shop = await makeShop();
    // Direct insert: makeShop itself retries collisions with a fresh code (withUniqueCode).
    const dup = { slug: `dup-${newId()}`, shopCode: shop.shopCode, name: "Dup", category: "cafe" };
    expect(await pgCode(() => db().insert(shops).values(dup))).toBe("23505");
    // The cast skips the brand on purpose: this proves the database check, not the normaliser.
    expect(await pgCode(() => makeShop({ shopCode: "ABC0O1" as ShopCode }))).toBe("23514");
  });

  it("content setting keys follow the key format", async () => {
    expect(
      await pgCode(() => db().insert(contentSettings).values({ key: "Bad Key!", value: [] })),
    ).toBe("23514");
  });

  it("two_factor_enabled cannot be NULL", async () => {
    const u = await makeUser();
    expect(
      await pgCode(() =>
        db().execute(sql`UPDATE users SET two_factor_enabled = NULL WHERE id = ${u.id}`),
      ),
    ).toBe("23502");
    const [row] = await db().select({ id: users.id }).from(users).where(eq(users.id, u.id));
    expect(row?.id).toBe(u.id);
  });
});

describe("[P0-03] geography locations", () => {
  it("round-trips { lng, lat } and measures distance in metres", async () => {
    const camden = await makeShop({ location: { lng: -0.1426, lat: 51.539 } });
    const leicester = await makeShop({ location: { lng: -1.1332, lat: 52.6369 } });
    const [row] = await db()
      .select({ location: shops.location })
      .from(shops)
      .where(eq(shops.id, camden.id));
    expect(row?.location?.lng).toBeCloseTo(-0.1426, 6);
    expect(row?.location?.lat).toBeCloseTo(51.539, 6);
    const [d] = await rows<{ m: number }>(sql`
      SELECT ST_Distance(a.location, b.location)::float8 AS m FROM shops a, shops b
      WHERE a.id = ${camden.id} AND b.id = ${leicester.id}`);
    // Camden → Leicester is roughly 141 km as the crow flies.
    expect(d?.m).toBeGreaterThan(135_000);
    expect(d?.m).toBeLessThan(147_000);
  });
});

describe("[P0-03] seed", () => {
  const categories = async () =>
    (
      await db()
        .select()
        .from(contentSettings)
        .where(eq(contentSettings.key, "marketplace_categories"))
    )[0]?.value;

  it("is idempotent: a second run inserts nothing and keeps admin changes", async () => {
    await runSeed(db());
    const edited = [{ slug: "edited", label: "Edited" }];
    await db()
      .update(contentSettings)
      .set({ value: edited })
      .where(eq(contentSettings.key, "marketplace_categories"));
    expect(await runSeed(db())).toEqual({ flags: 0, content: 0, repaired: 0 });
    expect(await categories()).toEqual(edited);
  });

  it("[P3-02b] staging turns review help (fix-qa-1212) on while no admin set it; never elsewhere; an admin's off stays", async () => {
    await runSeed(db());
    const flag = async () =>
      (await db().select().from(featureFlags).where(eq(featureFlags.key, "ai_review_help")))[0];
    const reset = () =>
      db()
        .update(featureFlags)
        .set({ enabled: false, updatedBy: null })
        .where(eq(featureFlags.key, "ai_review_help"));
    // SECURITY §12: the switch leaves one audit row, by the system.
    const seedAudits = () =>
      db()
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityId, "ai_review_help"), eq(auditLogs.actorRole, "system")));
    try {
      await reset();
      const before = (await seedAudits()).length;
      for (const appEnv of ["local", "test", "production", undefined]) {
        expect(await seedStagingReviewHelp(db(), appEnv)).toBe(false);
        expect((await flag())?.enabled).toBe(false);
      }
      expect(await seedAudits()).toHaveLength(before);
      // As the seed runs: moz_worker, so its grants cover the switch and the audit row.
      expect(await seedStagingReviewHelp(dbAs("system"), "staging")).toBe(true);
      expect((await flag())?.enabled).toBe(true);
      expect(await seedStagingReviewHelp(db(), "staging")).toBe(false); // already on

      const admin = await makeUser();
      await db()
        .update(featureFlags)
        .set({ enabled: false, updatedBy: admin.id })
        .where(eq(featureFlags.key, "ai_review_help"));
      expect(await seedStagingReviewHelp(db(), "staging")).toBe(false);
      expect((await flag())?.enabled).toBe(false);

      const rows = await seedAudits();
      expect(rows).toHaveLength(before + 1); // only the run that switched it on
      expect(rows.find((r) => r.meta.source === "db:seed")).toMatchObject({
        actorId: null,
        action: "feature_flag.set",
        entity: "feature_flag",
        meta: { enabled: true, source: "db:seed" },
      });
    } finally {
      await reset();
    }
  });

  it("[P5-14] staging's seed leaves review help off when an admin switched it, even once that admin's account is deleted", async () => {
    await runSeed(db());
    const key = "ai_review_help";
    const flag = async () =>
      (await db().select().from(featureFlags).where(eq(featureFlags.key, key)))[0];
    const switchOff = (updatedBy: string | null) =>
      db().update(featureFlags).set({ enabled: false, updatedBy }).where(eq(featureFlags.key, key));
    const record = (actorId: string | null, actorRole: string, entityId: string) =>
      db()
        .insert(auditLogs)
        .values({
          actorId,
          actorRole,
          action: "feature_flag.set",
          entity: "feature_flag",
          entityId,
          meta: { enabled: false },
        });
    const seedRun = () => seedStagingReviewHelp(dbAs("system"), "staging");
    try {
      const admin = await makeUser();
      // Another flag's switch, and the seed's own row for this one, are no admin's word on it.
      await record(admin.id, "admin:owner", "game_rewards");
      await record(null, "system", key);
      await switchOff(null);
      expect(await seedRun()).toBe(true);

      await switchOff(admin.id);
      await record(admin.id, "admin:owner", key);
      await db().delete(users).where(eq(users.id, admin.id));
      expect(await flag()).toMatchObject({ enabled: false, updatedBy: null });
      expect(await seedRun()).toBe(false);
      expect((await flag())?.enabled).toBe(false);
    } finally {
      await switchOff(null);
    }
  });

  it("[P4-01] replaces a stored value that fails its schema (the P0-03 plain-label categories) with the default", async () => {
    await runSeed(db());
    await db()
      .update(contentSettings)
      .set({ value: ["Electronics", "Other"] })
      .where(eq(contentSettings.key, "marketplace_categories"));
    expect((await runSeed(db())).repaired).toBe(1);
    expect(await categories()).toEqual([...MARKETPLACE_CATEGORIES_DEFAULT]);
  });
});
