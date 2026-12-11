import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { OverviewRole } from "@/lib/admin-overview";
import { generateMemberId, generateShopCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import { addDays, londonDate } from "@/lib/time";
import { mintAdminScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db, type Transaction } from "@/server/db/client";
import { auditLogs, failedJobs } from "@/server/db/schema";
import { overviewCacheKey, readAdminOverview } from "@/server/services/admin-overview";
import { makeUser } from "@/server/testing/factories";
import { makeAdmin } from "../fixtures/factories";
import type { Redis } from "ioredis";

/**
 * The admin Overview (P2-15 plan §6, §11; design check LOW 2): `admin_overview()` (0089) on a known fixture, the
 * sections each role gets (NULL from the definer otherwise), the definer's grants (aggregates only, no personal
 * column), one `admin.read` per view, the 60 s cache per role and the live read when the cache is down.
 */

const ROLES: OverviewRole[] = ["owner", "support", "moderator", "finance"];

class Rollback extends Error {}

/**
 * Runs `fn` on an empty platform inside one transaction that is rolled back: every table the Overview counts is
 * truncated first (guards off: `session_replication_role = replica`), so the numbers are exactly the fixture's.
 * `now()` is the transaction's start for the fixture and the definer alike.
 */
async function onEmptyPlatform(fn: (tx: Transaction) => Promise<void>): Promise<void> {
  try {
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`TRUNCATE shops, users, customer_profiles, ledger_entries, applications, plans,
        data_requests, account_recoveries, failed_jobs, integrity_issues, admin_members, moderation_items,
        moderation_appeals CASCADE`);
      await fn(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

/** `admin_overview()` as the web role under an admin's RLS settings, inside the fixture's transaction. */
async function overviewAs(tx: Transaction, userId: string): Promise<Record<string, unknown>> {
  // Inside a savepoint, so the role and settings (and a refusal) end with it.
  await tx.execute(sql`SAVEPOINT overview_as`);
  try {
    await tx.execute(sql`SET LOCAL ROLE moz_app`);
    await tx.execute(
      sql`SELECT set_config('app.scope', 'admin', true), set_config('app.user_id', ${userId}, true),
                 set_config('app.shop_id', '', true), set_config('app.view_session_id', '', true)`,
    );
    const [row] = await tx.execute<{ o: Record<string, unknown> }>(
      sql`SELECT admin_overview() AS o`,
    );
    if (!row) throw new Error("no row");
    return row.o;
  } finally {
    await tx.execute(sql`ROLLBACK TO SAVEPOINT overview_as`);
  }
}

async function addUser(tx: Transaction, opts: { erased?: boolean } = {}): Promise<string> {
  const id = newId();
  await tx.execute(sql`INSERT INTO users (id, name, email, email_verified, erased_at)
    VALUES (${id}, 'Fixture', ${`fx-${id}@test.moz.invalid`}, true, ${opts.erased ? sql`now()` : null})`);
  return id;
}

async function addShop(tx: Transaction, status: string, postcode: string | null): Promise<string> {
  const id = newId();
  await tx.execute(sql`INSERT INTO shops (id, slug, shop_code, name, category, status, postcode)
    VALUES (${id}, ${`fx-${id}`}, ${generateShopCode()}, 'Fixture shop', 'cafe', ${status}::shop_status, ${postcode})`);
  return id;
}

/** A ledger row at `at` (SQL: a timestamptz expression). */
const ledger = (
  tx: Transaction,
  shopId: string,
  type: string,
  points: number,
  at: ReturnType<typeof sql>,
) =>
  tx.execute(sql`INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, created_at)
    VALUES (gen_random_uuid(), gen_random_uuid(), ${shopId}, ${type}::ledger_type, ${points}, gen_random_uuid()::text, ${at})`);

/** 00:00 UK (plus `time`) on the UK day `days` before today, as of the transaction's now(). */
const ukDay = (days: number, time = "00:00:00") =>
  sql`(((now() AT TIME ZONE 'Europe/London')::date - ${days}::int)::timestamp + ${time}::time) AT TIME ZONE 'Europe/London'`;

async function fixture(tx: Transaction): Promise<Record<OverviewRole, string>> {
  const admins = {} as Record<OverviewRole, string>;
  for (const role of ROLES) {
    const id = await addUser(tx);
    await tx.execute(
      sql`INSERT INTO admin_members (user_id, role) VALUES (${id}, ${role}::admin_role)`,
    );
    admins[role] = id;
  }
  // Shops: NW ×2, then ten areas of one (AB … KT), plus E (expiring), SW (grace) and one without a postcode.
  const nw1 = await addShop(tx, "active", "NW1 8AB");
  const nw3 = await addShop(tx, "active", " nw3 2qq");
  const ones = [
    "AB1 1AA",
    "BA1 1AA",
    "CA1 1AA",
    "DA1 1AA",
    "EH1 1AA",
    "FK1 1AA",
    "GL1 1AA",
    "HA1 1AA",
    "IG1 1AA",
    "KT1 1AA",
  ];
  const oneIds: string[] = [];
  for (const pc of ones) oneIds.push(await addShop(tx, "active", pc));
  const expiring = await addShop(tx, "expiring", "E1 6AN");
  const grace = await addShop(tx, "grace", "SW1A 1AA");
  await addShop(tx, "active", null);
  await addShop(tx, "restricted", "M1 1AA");
  await addShop(tx, "suspended", "B1 1AA");
  const closed = await addShop(tx, "closed", "L1 8JQ");
  await addShop(tx, "pending", "G1 1AA");

  // Members: three customer accounts, one erased (admins have no customer profile).
  for (const erased of [false, false, true]) {
    const id = await addUser(tx, { erased });
    await tx.execute(sql`INSERT INTO customer_profiles (user_id, full_name, member_id)
      VALUES (${id}, 'Fixture member', ${generateMemberId()})`);
  }

  // Ledger: 3 visits today (10 gold each), a streak bonus (+20), a reversal (−10) and a redeem (0) today; a visit at
  // 00:00 UK six days ago (in the week, +5); one at 23:59:59 UK seven days ago (outside the week, in the 30 days);
  // one at 00:00 UK 29 days ago (the chart's first day); one at 23:59:59 UK 30 days ago (outside everything).
  for (let i = 0; i < 3; i++) await ledger(tx, nw1, "earn", 10, sql`now()`);
  await ledger(tx, nw1, "bonus_streak", 20, sql`now()`);
  await ledger(tx, nw1, "reversal", -10, sql`now()`);
  await ledger(tx, nw1, "redeem", 0, sql`now()`);
  await ledger(tx, nw3, "earn", 5, ukDay(6));
  await ledger(tx, nw3, "earn", 7, ukDay(7, "23:59:59"));
  await ledger(tx, nw3, "earn", 9, ukDay(29));
  await ledger(tx, nw3, "earn", 11, ukDay(30, "23:59:59"));

  // Applications: two waiting, one rejected.
  for (const status of ["pending", "pending", "rejected"]) {
    await tx.execute(sql`INSERT INTO applications (id, email, business_name, plan, payload, submission_id,
        terms_accepted_at, status, rejection_reason, reviewed_at)
      VALUES (gen_random_uuid(), ${`fx-${newId()}@test.moz.invalid`}, 'Fixture café', 'monthly', '{}'::jsonb,
        gen_random_uuid(), now(), ${status}, ${status === "rejected" ? "Not a hospitality business." : null},
        ${status === "rejected" ? sql`now()` : null})`);
  }

  // Plans (UK days): in the window today, +10 and +14; outside +15, −2 (grace) and a closed shop's +5.
  const today = londonDate(new Date());
  const plan = (shopId: string, days: number) =>
    tx.execute(sql`INSERT INTO plans (shop_id, type, starts_on, expires_on, expiry_set_on)
      VALUES (${shopId}, 'monthly', ${addDays(today, days - 40)}, ${addDays(today, days)}, ${addDays(today, days - 40)})`);
  await plan(oneIds[0] ?? "", 0);
  await plan(expiring, 10);
  await plan(nw3, 14);
  await plan(nw1, 15);
  await plan(grace, -2);
  await plan(closed, 5);

  // Data requests: due in 3 days, due in 8 days (not yet), overdue by a day, and a completed one past its date.
  // One open request per customer and kind (data_requests_one_open_uq): each gets its own customer.
  const request = async (due: ReturnType<typeof sql>, status = "pending") =>
    tx.execute(sql`INSERT INTO data_requests (id, user_id, kind, source, requested_by, due_at, status, finished_at)
      VALUES (gen_random_uuid(), ${await addUser(tx)}, 'export', 'admin', ${admins.support}, ${due},
        ${status}::data_request_status, ${status === "pending" ? null : sql`now()`})`);
  await request(sql`now() + interval '3 days'`);
  await request(sql`now() + interval '8 days'`);
  await request(sql`now() - interval '1 day'`);
  await request(sql`now() - interval '1 day'`, "completed");

  // Recoveries: one confirmed and waiting for the second admin, one not confirmed yet.
  const recovery = async (confirmed: boolean) =>
    tx.execute(sql`INSERT INTO account_recoveries (id, user_id, new_email, new_email_key, new_email_masked, opened_by,
        new_email_confirmed_at)
      VALUES (gen_random_uuid(), ${await addUser(tx)}, ${`new-${newId()}@example.com`}, ${newId().replaceAll("-", "").slice(0, 22)},
        'n***@example.com', ${admins.support}, ${confirmed ? sql`now()` : null})`);
  await recovery(true);
  await recovery(false);

  // Failed jobs: two still failed, one retrying, one discarded. Integrity: one open, one resolved.
  for (const status of ["failed", "failed", "retrying", "discarded"]) {
    await tx.execute(sql`INSERT INTO failed_jobs (id, queue, job_name, job_id, payload, error, attempts, status)
      VALUES (gen_random_uuid(), 'email', 'fixture', gen_random_uuid()::text, '{}'::jsonb, 'Error: x', 3,
        ${status}::failed_job_status)`);
  }
  for (const resolved of [false, true]) {
    await tx.execute(sql`INSERT INTO integrity_issues (id, "check", entity, entity_id, details, resolved_at)
      VALUES (gen_random_uuid(), 'receipt_numbers', 'shop', gen_random_uuid(), '{}'::jsonb,
        ${resolved ? sql`now()` : null})`);
  }
  return admins;
}

/** P4-04 plan §8: queue items (open, one past its due time, one decided) and appeals (two open, one denied). */
async function moderationFixture(tx: Transaction, actorId: string): Promise<void> {
  const target = () => sql`gen_random_uuid()`;
  await tx.execute(sql`INSERT INTO moderation_items (id, kind, target_id, source, opened_at, sla_due_at)
    VALUES (${target()}, 'listing', ${target()}, 'keyword', now(), now() + interval '48 hours'),
           (${target()}, 'seller', ${target()}, 'report', now() - interval '50 hours', now() - interval '2 hours'),
           (${target()}, 'offer', ${target()}, 'report', now(), now() + interval '1 hour')`);
  const [decided] = await tx.execute<{ id: string }>(sql`INSERT INTO moderation_items
      (id, kind, target_id, source, status, opened_at, sla_due_at, decided_at)
    VALUES (${target()}, 'listing', ${target()}, 'report', 'decided', now() - interval '60 hours',
            now() - interval '12 hours', now()) RETURNING id`);
  if (!decided) throw new Error("no item");
  const actions = await tx.execute<{
    id: string;
  }>(sql`INSERT INTO moderation_actions (id, item_id, actor_id, action, reason)
    SELECT gen_random_uuid(), ${decided.id}, ${actorId}, 'remove', 'Prohibited item' FROM generate_series(1, 3)
    RETURNING id`);
  const [a1, a2, a3] = actions.map((a) => a.id);
  await tx.execute(sql`INSERT INTO moderation_appeals (id, action_id, text, status, decided_at)
    VALUES (gen_random_uuid(), ${a1}, 'Please look again', 'open', NULL),
           (gen_random_uuid(), ${a2}, 'It was allowed', 'open', NULL),
           (gen_random_uuid(), ${a3}, 'Mistake', 'denied', now())`);
}

describe("[P2-15] admin_overview() on a known fixture", () => {
  it("[P2-15] every number, UK days at their edges, regions top 10 + other, and each role's NULL sections (L2)", async () => {
    await onEmptyPlatform(async (tx) => {
      const admins = await fixture(tx);
      await moderationFixture(tx, admins.moderator);
      const [{ today } = { today: "" }] = await tx.execute<{ today: string }>(
        sql`SELECT to_char((now() AT TIME ZONE 'Europe/London')::date, 'YYYY-MM-DD') AS today`,
      );
      const owner = await overviewAs(tx, admins.owner);
      expect(owner["kpis"]).toEqual({
        shopsActive: 15,
        shopsRestricted: 1,
        shopsSuspended: 1,
        members: 2,
        visits7d: 4,
        gold7d: 45,
        applicationsWaiting: 2,
      });
      const activity = owner["activity"] as { date: string; visits: number }[];
      expect(activity).toHaveLength(30);
      expect(activity.at(-1)).toEqual({ date: today, visits: 3 });
      expect(activity[0]).toEqual({ date: addDays(today, -29), visits: 1 });
      expect(activity.find((d) => d.date === addDays(today, -6))?.visits).toBe(1);
      expect(activity.find((d) => d.date === addDays(today, -7))?.visits).toBe(1);
      expect(activity.reduce((n, d) => n + d.visits, 0)).toBe(6);
      expect(owner["regions"]).toEqual({
        top: [
          { area: "NW", shops: 2 },
          ...["AB", "BA", "CA", "DA", "E", "EH", "FK", "GL", "HA"].map((area) => ({
            area,
            shops: 1,
          })),
        ],
        other: 4, // IG, KT, SW and the shop without a postcode
      });
      expect(owner).toMatchObject({
        plansExpiring: 3,
        dataRequestsDue: 1,
        dataRequestsOverdue: 1,
        recoveriesWaiting: 1,
        failedJobs: 2,
        integrityOpen: 1,
        // P4-04 plan §8: 3 open items (1 past its 48 hours; the decided one isn't counted), 2 open appeals.
        moderationOpen: 3,
        moderationBreached: 1,
        appealsWaiting: 2,
      });

      const hidden = (o: Record<string, unknown>) =>
        Object.entries(o)
          .filter(([, v]) => v === null)
          .map(([k]) => k)
          .sort();
      expect(hidden(owner)).toEqual([]);
      const support = await overviewAs(tx, admins.support);
      expect(hidden(support)).toEqual([
        "appealsWaiting",
        "failedJobs",
        "integrityOpen",
        "moderationBreached",
        "moderationOpen",
        "plansExpiring",
      ]);
      expect(support).toMatchObject({
        dataRequestsDue: 1,
        dataRequestsOverdue: 1,
        recoveriesWaiting: 1,
      });
      const finance = await overviewAs(tx, admins.finance);
      expect(hidden(finance)).toEqual([
        "appealsWaiting",
        "dataRequestsDue",
        "dataRequestsOverdue",
        "failedJobs",
        "fraudOpen",
        "integrityOpen",
        "moderationBreached",
        "moderationOpen",
        "recoveriesWaiting",
      ]);
      expect(finance["plansExpiring"]).toBe(3);
      const moderator = await overviewAs(tx, admins.moderator);
      expect(hidden(moderator)).toEqual([
        "dataRequestsDue",
        "dataRequestsOverdue",
        "failedJobs",
        "integrityOpen",
        "plansExpiring",
        "recoveriesWaiting",
      ]);
      expect(moderator).toMatchObject({
        moderationOpen: 3,
        moderationBreached: 1,
        appealsWaiting: 2,
      });
      // The shared sections are the same for every role.
      for (const o of [support, finance, moderator]) {
        expect(o["kpis"]).toEqual(owner["kpis"]);
        expect(o["regions"]).toEqual(owner["regions"]);
      }
    });
  });

  it("[P2-15] an empty platform: zeros, 30 zero days, no regions", async () => {
    await onEmptyPlatform(async (tx) => {
      const id = await addUser(tx);
      await tx.execute(sql`INSERT INTO admin_members (user_id, role) VALUES (${id}, 'owner')`);
      const o = await overviewAs(tx, id);
      expect(o["kpis"]).toEqual({
        shopsActive: 0,
        shopsRestricted: 0,
        shopsSuspended: 0,
        members: 0,
        visits7d: 0,
        gold7d: 0,
        applicationsWaiting: 0,
      });
      expect((o["activity"] as { visits: number }[]).every((d) => d.visits === 0)).toBe(true);
      expect(o["regions"]).toEqual({ top: [], other: 0 });
    });
  });
});

describe("[P2-15] admin_overview(): who may call it and what its owner can read", () => {
  it("[P2-15] a signed-in non-admin and a removed admin are refused (insufficient_privilege)", async () => {
    await onEmptyPlatform(async (tx) => {
      const plain = await addUser(tx);
      const removed = await addUser(tx);
      await tx.execute(
        sql`INSERT INTO admin_members (user_id, role, active) VALUES (${removed}, 'owner', false)`,
      );
      for (const id of [plain, removed]) {
        await expect(overviewAs(tx, id)).rejects.toMatchObject({ cause: { code: "42501" } });
      }
    });
  });

  it("[P2-15] catalog: definer owned by NOLOGIN moz_admin_overview, pinned search_path, EXECUTE only to moz_app, no personal column", async () => {
    const [fn] = await db().execute<{
      owner: string;
      definer: boolean;
      config: string[] | null;
      public_exec: boolean;
      app_exec: boolean;
      auth_exec: boolean;
      worker_exec: boolean;
    }>(sql`SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.proconfig AS config,
        has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
        has_function_privilege('moz_app', p.oid, 'EXECUTE') AS app_exec,
        has_function_privilege('moz_auth', p.oid, 'EXECUTE') AS auth_exec,
        has_function_privilege('moz_worker', p.oid, 'EXECUTE') AS worker_exec
      FROM pg_proc p WHERE p.proname = 'admin_overview' AND p.pronamespace = 'public'::regnamespace`);
    expect(fn).toMatchObject({
      owner: "moz_admin_overview",
      definer: true,
      config: ["search_path=pg_catalog, public, pg_temp"],
      public_exec: false,
      app_exec: true,
      auth_exec: false,
      worker_exec: false,
    });
    const [role] = await db().execute<{ login: boolean; bypass: boolean }>(
      sql`SELECT rolcanlogin AS login, rolbypassrls AS bypass FROM pg_roles WHERE rolname = 'moz_admin_overview'`,
    );
    expect(role).toEqual({ login: false, bypass: false });
    // Column grants only: no table-wide SELECT, and none of the personal columns.
    const personal: [string, string][] = [
      ["users", "email"],
      ["users", "name"],
      ["customer_profiles", "full_name"],
      ["customer_profiles", "phone_enc"],
      ["customer_profiles", "member_id"],
      ["applications", "email"],
      ["applications", "business_name"],
      ["applications", "payload"],
      ["account_recoveries", "new_email"],
      ["data_requests", "user_id"],
      ["failed_jobs", "payload"],
      ["failed_jobs", "error"],
      ["shops", "name"],
      ["ledger_entries", "membership_id"],
    ];
    for (const [table, column] of personal) {
      const [r] = await db().execute<{ ok: boolean }>(
        sql`SELECT has_column_privilege('moz_admin_overview', ${table}, ${column}, 'SELECT') AS ok`,
      );
      expect(r?.ok, `${table}.${column}`).toBe(false);
    }
    const [tables] = await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n
      FROM information_schema.role_table_grants WHERE grantee = 'moz_admin_overview'`);
    expect(tables?.n).toBe(0);
  });
});

describe("[P2-15] readAdminOverview: audit, cache and roles", () => {
  async function adminScope(role: OverviewRole) {
    const user = await makeUser();
    await makeAdmin(user.id, role);
    return mintAdminScope({ userId: user.id, role });
  }

  const readsBy = (userId: string) =>
    db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorId, userId),
          eq(auditLogs.action, "admin.read"),
          eq(auditLogs.entity, "overview"),
        ),
      );

  it("[P2-15] one admin.read per view (also from the cache); a second view within 60 s is the cached numbers", async () => {
    const redis = cacheRedis();
    await redis.del(cacheKey(overviewCacheKey("owner")));
    const owner = await adminScope("owner");
    const first = await readAdminOverview(owner);
    // The cache write isn't awaited by the read: wait for it to land.
    for (
      let i = 0;
      i < 50 && (await redis.get(cacheKey(overviewCacheKey("owner")))) === null;
      i++
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await redis.ttl(cacheKey(overviewCacheKey("owner")))).toBeGreaterThan(50);
    await db().insert(failedJobs).values({
      queue: "email",
      jobName: "overview-cache-probe",
      jobId: newId(),
      payload: {},
      error: "Error: x",
      attempts: 3,
    });
    const second = await readAdminOverview(owner);
    expect(second.aggregates.failedJobs).toBe(first.aggregates.failedJobs);
    await redis.del(cacheKey(overviewCacheKey("owner")));
    const third = await readAdminOverview(owner);
    expect(third.aggregates.failedJobs).toBe((first.aggregates.failedJobs ?? 0) + 1);
    const reads = await readsBy(owner.userId);
    expect(reads).toHaveLength(3);
    expect(
      reads.every((r) => JSON.stringify(r.meta) === JSON.stringify({ reason: "overview" })),
    ).toBe(true);
    await db().delete(failedJobs).where(eq(failedJobs.jobName, "overview-cache-probe"));
    await redis.del(cacheKey(overviewCacheKey("owner")));
  });

  it("[P2-15] the cache is per role: support never gets the owner's numbers", async () => {
    const redis = cacheRedis();
    await redis.set(
      cacheKey(overviewCacheKey("owner")),
      JSON.stringify({ planted: true }),
      "EX",
      60,
    );
    await redis.del(cacheKey(overviewCacheKey("support")));
    const support = await readAdminOverview(await adminScope("support"));
    expect(support.aggregates.failedJobs).toBeNull();
    expect(support.aggregates.integrityOpen).toBeNull();
    await redis.del(cacheKey(overviewCacheKey("owner")), cacheKey(overviewCacheKey("support")));
  });

  it("[P2-15] a cached value of the wrong shape is refused (no partial numbers)", async () => {
    const redis = cacheRedis();
    await redis.set(cacheKey(overviewCacheKey("finance")), JSON.stringify({ kpis: {} }), "EX", 60);
    await expect(readAdminOverview(await adminScope("finance"))).rejects.toThrow();
    await redis.del(cacheKey(overviewCacheKey("finance")));
  });

  it("[P2-15] redis-cache down → computed live, still one admin.read", async () => {
    const down = {
      get: () => Promise.reject(new Error("redis down")),
      set: () => Promise.reject(new Error("redis down")),
    } as unknown as Redis;
    const owner = await adminScope("owner");
    const res = await readAdminOverview(owner, { redis: down });
    expect(res.aggregates.kpis.shopsActive).toBeGreaterThanOrEqual(0);
    expect(await readsBy(owner.userId)).toHaveLength(1);
  });

  it("[P2-15] the newest 5 pending applications for owner, support and finance only (their own repo)", async () => {
    const redis = cacheRedis();
    for (const role of ROLES) await redis.del(cacheKey(overviewCacheKey(role)));
    for (const role of ROLES) {
      const res = await readAdminOverview(await adminScope(role));
      if (role === "moderator") expect(res.applications, role).toBeNull();
      else {
        expect(Array.isArray(res.applications), role).toBe(true);
        expect(res.applications?.length ?? 99, role).toBeLessThanOrEqual(5);
        expect(
          res.applications?.every((a) => a.status === "pending"),
          role,
        ).toBe(true);
      }
    }
    for (const role of ROLES) await redis.del(cacheKey(overviewCacheKey(role)));
  });
});
