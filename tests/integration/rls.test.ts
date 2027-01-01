import { readdirSync, readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import {
  authScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  auditLogs,
  customerProfiles,
  memberships,
  outbox,
  passkeys,
  sessions,
  shopGallery,
  shopStaff,
  twoFactors,
  uploads,
  verifications,
} from "@/server/db/schema";
import { timedSweep } from "@/server/jobs/handlers";
import { replayOutbox, sweepOutbox } from "@/server/jobs/relay";
import { adminRead, transaction, withScope } from "@/server/repos/_base";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { rlsState } from "../../scripts/check-migrations";

const EMPTY_EXPIRY_RUN = {
  checked: 0,
  warned30: 0,
  warned7: 0,
  expired: 0,
  expiredGold: 0,
  forfeited: 0,
  forfeitedGold: 0,
  capped: false,
};

/**
 * P0-20 (SECURITY §3): Row-Level Security as the second wall. Every query here runs WITHOUT the app filter
 * (no `inShop`/`ownedBy`, no WHERE on the tenant column), as the real roles, so only RLS decides what is seen.
 */
async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

type Ids = Awaited<ReturnType<typeof buildWorld>>;
let w: Ids;

/**
 * P2-05 (C-126): an upload as the pipeline leaves it: a receipt photo just issued, or a processed shop photo
 * (in the gallery when `position` is given). Inserted as the table owner, so RLS plays no part in the setup.
 */
async function makeUpload(
  shopId: string,
  purpose: "receipt" | "logo" | "gallery",
  position?: number,
): Promise<{ uploadId: string; galleryId: string | null }> {
  const uploadId = newId();
  const now = new Date();
  const base = {
    id: uploadId,
    shopId,
    purpose,
    contentType: "image/jpeg",
    size: 1000,
    expiresAt: new Date(now.getTime() + 60_000),
  };
  await db()
    .insert(uploads)
    .values(
      purpose === "receipt"
        ? { ...base, status: "issued" }
        : {
            ...base,
            status: "ready",
            etag: '"etag"',
            submittedAt: now,
            processedAt: now,
            variants: [
              {
                format: "webp",
                width: 800,
                height: 600,
                key: `public/shops/${shopId}/${uploadId}/800.webp`,
              },
            ],
          },
    );
  if (position === undefined) return { uploadId, galleryId: null };
  const galleryId = newId();
  await db().insert(shopGallery).values({ id: galleryId, shopId, uploadId, position });
  return { uploadId, galleryId };
}

async function buildWorld() {
  const [shopA, shopB, shopPending] = await Promise.all([
    makeShop({ status: "active" }),
    makeShop({ status: "active" }),
    makeShop({ status: "pending" }),
  ]);
  const [ownerA, ownerB, custA, custB, admin] = await Promise.all([
    makeUser({ password: "x-not-used-x-not-used" }),
    makeUser({ password: "x-not-used-x-not-used" }),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await makeStaff(shopA.id, ownerA.id, "owner");
  await makeStaff(shopB.id, ownerB.id, "owner");
  await makeAdmin(admin.id, "owner");
  await makeMembership(custA.id, shopA.id);
  await makeMembership(custB.id, shopB.id);
  await makeMembership(custB.id, shopA.id);
  await makeCustomerProfile(custA.id);
  await makeCustomerProfile(custB.id);
  const future = new Date(Date.now() + 86_400_000);
  for (const u of [ownerA, custA, custB]) {
    await db()
      .insert(sessions)
      .values({ userId: u.id, token: `tok-${newId()}`, expiresAt: future });
  }
  for (const u of [custA, custB]) {
    await db()
      .insert(passkeys)
      .values({
        userId: u.id,
        publicKey: "pk",
        credentialID: `cred-${newId()}`,
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      });
  }
  for (const u of [ownerA, ownerB]) {
    await db().insert(twoFactors).values({ userId: u.id, secret: "s", backupCodes: "b" });
  }
  await db()
    .insert(verifications)
    .values({ identifier: "x@test.moz.invalid", value: "v", expiresAt: future });
  await db()
    .insert(auditLogs)
    .values([
      { actorRole: "system", action: "test.a", entity: "t" },
      { actorRole: "system", action: "test.b", entity: "t" },
    ]);
  await db()
    .insert(outbox)
    .values({ id: newId(), queue: "email", jobName: "staff-lockout", payload: { v: 1, data: {} } });
  const photos = {
    logoA: await makeUpload(shopA.id, "logo"),
    galleryA: await makeUpload(shopA.id, "gallery", 0),
    receiptA: await makeUpload(shopA.id, "receipt"),
    galleryB: await makeUpload(shopB.id, "gallery", 0),
    receiptB: await makeUpload(shopB.id, "receipt"),
  };
  return { shopA, shopB, shopPending, ownerA, ownerB, custA, custB, admin, photos };
}

const scopes = () => ({
  shopA: mintShopScope({ userId: w.ownerA.id, shopId: w.shopA.id, role: "owner" }),
  custA: mintCustomerScope({ userId: w.custA.id }),
  admin: mintAdminScope({ userId: w.admin.id, role: "owner" }),
  pub: publicScope("test: what any visitor may see"),
});

/** Rows of `table` visible to `scope`, by the given column (no WHERE: RLS alone filters). `'x'` for any table. */
async function visible(scope: Scope, table: string, column = "id"): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ v: string }>(sql.raw(`SELECT ${column}::text AS v FROM ${table} ORDER BY 1`)),
  );
  return [...rows].map((r) => r.v);
}

beforeAll(async () => {
  w = await buildWorld();
});

describe("[P0-20] catalog: every table has RLS enabled, forced and a policy, unless declared global", () => {
  it("matches the migrations' declarations on the live database", async () => {
    const files = readdirSync("drizzle")
      .filter((f) => f.endsWith(".sql"))
      .map((name) => ({ name, sql: readFileSync(`drizzle/${name}`, "utf8") }));
    const globals = new Set(rlsState(files).global.keys());
    const tables = await db().execute<{
      name: string;
      rls: boolean;
      forced: boolean;
      policies: number;
      partition: boolean;
      webAccess: boolean;
    }>(sql`
      SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)
               AS policies,
             c.relispartition AS partition,
             (has_table_privilege('moz_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
               OR has_table_privilege('moz_auth', c.oid, 'SELECT, INSERT, UPDATE, DELETE')) AS "webAccess"
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'spatial_ref_sys'`);
    expect(tables.length).toBeGreaterThan(15);
    for (const t of tables) {
      if (globals.has(t.name)) continue;
      if (t.partition) {
        // P1-10 (security design check H1): a partition is reached only through its parent's policies. Read
        // directly it has RLS forced, no policy (deny) and no web-role privileges at all.
        expect({ name: t.name, rls: t.rls, forced: t.forced, webAccess: t.webAccess }).toEqual({
          name: t.name,
          rls: true,
          forced: true,
          webAccess: false,
        });
        continue;
      }
      expect({ name: t.name, rls: t.rls, forced: t.forced, hasPolicy: t.policies > 0 }).toEqual({
        name: t.name,
        rls: true,
        forced: true,
        hasPolicy: true,
      });
    }
  });

  it("role attributes: only moz_worker bypasses RLS; none is a superuser", async () => {
    const roles = await db().execute<{ name: string; bypass: boolean; superuser: boolean }>(sql`
      SELECT rolname AS name, rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles
      WHERE rolname IN ('moz_app', 'moz_auth', 'moz_worker') ORDER BY 1`);
    expect([...roles]).toEqual([
      { name: "moz_app", bypass: false, superuser: false },
      { name: "moz_auth", bypass: false, superuser: false },
      { name: "moz_worker", bypass: true, superuser: false },
    ]);
  });

  it("[P5-14] moz_auth updates only the users columns that sign-in and enrolment write", async () => {
    const allowed = [
      "email_verified", // the library: a Google or email-link sign-in verifies the address
      "inactive_flagged_at", // sessions_mark_sign_in (0076), as the role that adds the session
      "last_sign_in_at", // the same trigger
      "name", // /update-user, and the invite's name
      "two_factor_enabled", // the library's TOTP enrolment; an invite undone
      "updated_at", // sent with every update
    ];
    const columns = await db().execute<{ name: string; may: boolean }>(sql`
      SELECT attname AS name, has_column_privilege('moz_auth', attrelid, attnum, 'UPDATE') AS may
        FROM pg_attribute WHERE attrelid = 'public.users'::regclass AND attnum > 0 AND NOT attisdropped
       ORDER BY 1`);
    expect(columns.filter((c) => c.may).map((c) => c.name)).toEqual(allowed);
    const user = await makeUser();
    const auth = authScope("test: which users columns the identity role may write");
    for (const { name, may } of columns) {
      const code = await pgCode(() =>
        withScope(auth, (q) =>
          q.execute(
            sql`UPDATE users SET ${sql.identifier(name)} = ${sql.identifier(name)} WHERE id = ${user.id}`,
          ),
        ),
      );
      expect({ name, code }).toEqual({ name, code: may ? undefined : "42501" });
    }
  });

  it("[P5-14] each user update Better Auth makes on our endpoints passes as moz_auth", async () => {
    const { internalAdapter } = await getAuth().$context;
    const user = await makeUser();
    const updates = [
      { emailVerified: true }, // Google and email-link sign-in
      { twoFactorEnabled: true }, // TOTP enrolment
      { name: "New name" }, // /update-user
    ];
    for (const update of updates) {
      const after: unknown = await internalAdapter.updateUser(user.id, update);
      expect(after).toMatchObject(update);
    }
  });

  it("[P2-05] C-125 moz_worker reaches the identity tables only as the invite sweep and the seed need", async () => {
    const table = await db().execute<{ name: string; privileges: string[] }>(sql`
      SELECT t AS name,
             ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES',
                                              'TRIGGER']) p
                   WHERE has_table_privilege('moz_worker', t, p)) AS privileges
      FROM unnest(ARRAY['accounts', 'passkeys', 'sessions', 'two_factors', 'verifications']) t ORDER BY 1`);
    expect([...table]).toEqual([
      { name: "accounts", privileges: ["INSERT", "DELETE"] },
      { name: "passkeys", privileges: ["DELETE"] },
      { name: "sessions", privileges: ["DELETE"] },
      { name: "two_factors", privileges: ["INSERT", "DELETE"] },
      // P2-13 step F: the retention purge removes verifications 24 h after expiry (guarded, drizzle/0076).
      { name: "verifications", privileges: ["DELETE"] },
    ]);
    const readable = await db().execute<{ col: string }>(sql`
      SELECT c.table_name || '.' || c.column_name AS col FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.table_name IN ('accounts', 'passkeys', 'sessions', 'two_factors', 'verifications')
        AND has_column_privilege('moz_worker', format('public.%I', c.table_name), c.column_name, 'SELECT')
      ORDER BY 1`);
    expect([...readable].map((r) => r.col)).toEqual([
      "accounts.id",
      "accounts.provider_id",
      "accounts.user_id",
      "passkeys.id",
      "passkeys.user_id",
      // P2-13 step F: expiry for the purge, start time and device signals for the 90-day clean-up (only nulled).
      "sessions.created_at",
      "sessions.expires_at",
      "sessions.id",
      "sessions.ip_address",
      "sessions.mfa_verified", // P5-14: no push to a team account's session without its second factor
      "sessions.user_agent",
      "sessions.user_id",
      "two_factors.id",
      "two_factors.user_id",
      "two_factors.verified",
      "verifications.expires_at",
      "verifications.id",
    ]);
    // Any secret-shaped column in any table (a token, password, secret or backup code; not a hash of one) stays
    // out of the worker's reach, so a future table can't hand it back through the default privileges.
    const secrets = await db().execute<{ col: string }>(sql`
      SELECT c.table_name || '.' || c.column_name AS col FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND (c.column_name ~ '(^|_)(token|password|secret)$' OR c.column_name = 'backup_codes'
             OR (c.table_name = 'verifications' AND c.column_name = 'value'))
        AND (has_column_privilege('moz_worker', format('public.%I', c.table_name), c.column_name, 'SELECT')
             OR has_column_privilege('moz_worker', format('public.%I', c.table_name), c.column_name, 'UPDATE'))
      ORDER BY 1`);
    expect([...secrets].map((r) => r.col)).toEqual([]);
  });

  it("[P3-14] moz_rls on users: SELECT on id, blocked_at, erased_at; UPDATE on id only (the erasure lock); nothing table-wide", async () => {
    const cols = await db().execute<{ priv: string }>(sql`
      SELECT privilege_type || ' ' || column_name AS priv FROM information_schema.column_privileges
      WHERE grantee = 'moz_rls' AND table_schema = 'public' AND table_name = 'users'
      ORDER BY 1`);
    expect([...cols].map((c) => c.priv)).toEqual([
      "SELECT blocked_at",
      "SELECT erased_at",
      "SELECT id",
      "UPDATE id",
    ]);
    const table = await db().execute<{ privilege_type: string }>(sql`
      SELECT privilege_type FROM information_schema.table_privileges
      WHERE grantee = 'moz_rls' AND table_schema = 'public' AND table_name = 'users'`);
    expect([...table]).toEqual([]);
  });

  it("[P5-14] moz_data_request on sessions: reads no token, clears the device signals past 90 days and nothing else", async () => {
    const cols = await db().execute<{ priv: string }>(sql`
      SELECT privilege_type || ' ' || column_name AS priv FROM information_schema.column_privileges
      WHERE grantee = 'moz_data_request' AND table_schema = 'public' AND table_name = 'sessions'
      ORDER BY 1`);
    expect([...cols].map((c) => c.priv)).toEqual([
      "SELECT created_at",
      "SELECT expires_at",
      "SELECT id",
      "SELECT ip_address",
      "SELECT user_agent",
      "SELECT user_id",
      "UPDATE ip_address",
      "UPDATE user_agent",
    ]);
    const policies = await db().execute<{
      cmd: string;
      qual: string;
      with_check: string | null;
    }>(sql`
      SELECT cmd, qual, with_check FROM pg_policies
      WHERE tablename = 'sessions' AND 'moz_data_request' = ANY (roles) ORDER BY cmd`);
    expect([...policies]).toEqual([
      { cmd: "SELECT", qual: "true", with_check: null },
      {
        cmd: "UPDATE",
        qual: "(created_at < (now() - '90 days'::interval))",
        with_check: "((ip_address IS NULL) AND (user_agent IS NULL))",
      },
    ]);
  });

  it("[P5-14] moz_moderation on users: SELECT on id and erased_at, UPDATE on id only (the erasure lock), and no row can change", async () => {
    const cols = await db().execute<{ priv: string }>(sql`
      SELECT privilege_type || ' ' || column_name AS priv FROM information_schema.column_privileges
      WHERE grantee = 'moz_moderation' AND table_schema = 'public' AND table_name = 'users'
      ORDER BY 1`);
    expect([...cols].map((c) => c.priv)).toEqual(["SELECT erased_at", "SELECT id", "UPDATE id"]);
    const policies = await db().execute<{ cmd: string; with_check: string | null }>(sql`
      SELECT cmd, with_check FROM pg_policies
      WHERE tablename = 'users' AND 'moz_moderation' = ANY (roles) ORDER BY cmd`);
    expect([...policies]).toEqual([
      { cmd: "SELECT", with_check: null },
      { cmd: "UPDATE", with_check: "false" },
    ]);
    const u = await makeUser();
    const as = (q: ReturnType<typeof sql>) =>
      db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE moz_moderation`);
        return [...(await tx.execute<{ id: string }>(q))].map((r) => r.id);
      });
    // It can lock the row (the definers' FOR KEY SHARE) and change nothing, not even id to itself.
    expect(await as(sql`SELECT id FROM users WHERE id = ${u.id}::uuid FOR KEY SHARE`)).toEqual([
      u.id,
    ]);
    for (const q of [
      sql`UPDATE users SET id = id WHERE id = ${u.id}::uuid`,
      sql`UPDATE users SET erased_at = now() WHERE id = ${u.id}::uuid`,
    ])
      expect(await pgCode(() => as(q))).toBe("42501");
  });
});

describe("[P0-20] AC1: with the app filter removed, RLS alone blocks cross-shop reads", () => {
  it("shop scope sees only its own shop's members, team and identity rows", async () => {
    const { shopA } = scopes();
    expect(await visible(shopA, "memberships", "shop_id")).toEqual([w.shopA.id, w.shopA.id]);
    expect(await visible(shopA, "shop_staff", "shop_id")).toEqual([w.shopA.id]);
    expect(await visible(shopA, "users")).toEqual([w.ownerA.id]);
    expect(await visible(shopA, "sessions", "user_id")).toEqual([w.ownerA.id]);
    expect(await visible(shopA, "customer_profiles", "user_id")).toEqual([]);
    expect(await visible(shopA, "admin_members", "user_id")).toEqual([]);
    expect(await visible(shopA, "audit_logs")).toEqual([]);
    expect(await visible(shopA, "passkeys", "user_id")).toEqual([]);
    // C-126: an owner sees every upload and gallery row of its own shop, none of shop B's.
    const p = w.photos;
    expect(await visible(shopA, "uploads")).toEqual(
      [p.logoA.uploadId, p.galleryA.uploadId, p.receiptA.uploadId].sort(),
    );
    expect(await visible(shopA, "uploads", "shop_id")).toEqual([
      w.shopA.id,
      w.shopA.id,
      w.shopA.id,
    ]);
    expect(await visible(shopA, "shop_gallery")).toEqual([p.galleryA.galleryId]);
  });

  it("customer scope sees only their own rows", async () => {
    const { custA } = scopes();
    expect(await visible(custA, "memberships", "user_id")).toEqual([w.custA.id]);
    expect(await visible(custA, "customer_profiles", "user_id")).toEqual([w.custA.id]);
    expect(await visible(custA, "users")).toEqual([w.custA.id]);
    expect(await visible(custA, "sessions", "user_id")).toEqual([w.custA.id]);
    expect(await visible(custA, "passkeys", "user_id")).toEqual([w.custA.id]);
    expect(await visible(custA, "shop_staff")).toEqual([]);
    expect(await visible(custA, "admin_members", "user_id")).toEqual([]);
    expect(await visible(custA, "audit_logs")).toEqual([]);
    expect(await visible(custA, "uploads")).toEqual([]);
    expect(await visible(custA, "shop_gallery")).toEqual([]);
  });

  it("shops: the public directory never shows a pending shop; the team sees its own row", async () => {
    const { pub, shopA } = scopes();
    const listed = await visible(pub, "shops");
    expect(listed).toEqual(expect.arrayContaining([w.shopA.id, w.shopB.id]));
    expect(listed).not.toContain(w.shopPending.id);
    expect(await visible(pub, "users")).toEqual([]);
    expect(await visible(pub, "memberships")).toEqual([]);
    expect(await visible(pub, "uploads")).toEqual([]);
    expect(await visible(pub, "shop_gallery")).toEqual([]);
    expect(await visible(shopA, "shops")).toContain(w.shopA.id);
  });

  it("the identity and system tables are not readable by the web role at all", async () => {
    const { custA, shopA } = scopes();
    for (const table of [
      "two_factors",
      "verifications",
      "outbox",
      "failed_jobs",
      "job_heartbeats",
    ]) {
      expect(await pgCode(() => visible(custA, table, "'x'")), table).toBe("42501");
      expect(await pgCode(() => visible(shopA, table, "'x'")), table).toBe("42501");
    }
  });

  it("a scope whose role no longer exists, or was never real, sees nothing (the DB checks the role)", async () => {
    const forged = mintShopScope({ userId: w.ownerA.id, shopId: w.shopB.id, role: "owner" });
    expect(await visible(forged, "memberships")).toEqual([]);
    // Not an admin in admin_members: no cross-shop rows, only what the user owns anyway.
    const fakeAdmin = mintAdminScope({ userId: w.custA.id, role: "owner" });
    expect(await visible(fakeAdmin, "memberships", "user_id")).toEqual([w.custA.id]);
    expect(await visible(fakeAdmin, "shops")).not.toContain(w.shopPending.id);
    const lone = await makeUser();
    const shop = await makeShop({ status: "active" });
    await makeStaff(shop.id, lone.id, "staff");
    const other = await makeUser();
    await makeMembership(other.id, shop.id);
    const scope = mintShopScope({ userId: lone.id, shopId: shop.id, role: "staff" });
    expect(await visible(scope, "memberships", "shop_id")).toEqual([shop.id]);
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, lone.id));
    expect(await visible(scope, "memberships")).toEqual([]);
  });

  it("admin scope (active admin) reads across shops; adminRead writes one audit row per read", async () => {
    const { admin } = scopes();
    const all = await visible(admin, "memberships", "shop_id");
    expect(all).toEqual(expect.arrayContaining([w.shopA.id, w.shopB.id]));
    expect(await visible(admin, "shops")).toContain(w.shopPending.id);
    const before = await db().select().from(auditLogs).where(eq(auditLogs.action, "admin.read"));
    const rows = await adminRead(
      admin,
      { entity: "memberships", reason: "test: support lookup" },
      (tx) => tx.select().from(memberships),
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const after = await db().select().from(auditLogs).where(eq(auditLogs.action, "admin.read"));
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ actorId: w.admin.id, entity: "memberships" });
  });
});

describe("[P0-20] AC1: with the app filter removed, RLS alone blocks cross-shop writes", () => {
  it("shop scope: an unfiltered UPDATE touches only its own shop; inserting into another shop fails", async () => {
    const { shopA } = scopes();
    // Memberships: a team's counter writes need an approval's ledger row since P1-12 (0029), so the probe takes
    // the rows an UPDATE could touch (FOR UPDATE applies the update policy): only its own shop's.
    const lockable = await withScope(shopA, (q) =>
      q.execute(sql`SELECT shop_id FROM memberships FOR UPDATE`),
    );
    expect([...lockable].map((r) => (r as { shop_id: string }).shop_id)).toEqual([
      w.shopA.id,
      w.shopA.id,
    ]);

    const renamed = await withScope(shopA, (q) =>
      q.execute(sql`UPDATE shops SET description = 'rls probe' RETURNING id`),
    );
    expect([...renamed].map((r) => (r as { id: string }).id)).toEqual([w.shopA.id]);

    const intruder = await makeUser();
    expect(
      await pgCode(() =>
        withScope(shopA, (q) =>
          q.insert(shopStaff).values({ shopId: w.shopB.id, userId: intruder.id, role: "owner" }),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(shopA, (q) =>
          q.insert(memberships).values({ userId: intruder.id, shopId: w.shopB.id }),
        ),
      ),
    ).toBe("42501");
  });

  it("customer scope: unfiltered UPDATE/DELETE touch only their own rows; inserting for another user fails", async () => {
    const { custA } = scopes();
    const renamed = await withScope(custA, (q) =>
      q
        .update(customerProfiles)
        .set({ fullName: "RLS Probe" })
        .returning({ id: customerProfiles.userId }),
    );
    expect(renamed.map((r) => r.id)).toEqual([w.custA.id]);
    const ended = await withScope(custA, (q) =>
      q.delete(sessions).returning({ id: sessions.userId }),
    );
    expect(ended.map((r) => r.id)).toEqual([w.custA.id]);
    expect(await db().select().from(sessions).where(eq(sessions.userId, w.custB.id))).toHaveLength(
      1,
    );
    expect(
      await pgCode(() =>
        withScope(custA, (q) =>
          q.insert(memberships).values({ userId: w.custB.id, shopId: w.shopPending.id }),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(custA, (q) =>
          q.update(accounts).set({ scope: "x" }).returning({ id: accounts.id }),
        ),
      ),
    ).toBe("42501");
  });

  it("[P2-05] C-126 uploads and shop_gallery: another shop's owner or staff touches none of shop A's rows", async () => {
    const p = w.photos;
    const staffB = await makeUser();
    await makeStaff(w.shopB.id, staffB.id, "staff");
    const others = [
      {
        label: "owner B",
        scope: mintShopScope({ userId: w.ownerB.id, shopId: w.shopB.id, role: "owner" }),
        own: [p.galleryB.uploadId, p.receiptB.uploadId].sort(),
      },
      {
        label: "staff B",
        scope: mintShopScope({ userId: staffB.id, shopId: w.shopB.id, role: "staff" }),
        own: [p.receiptB.uploadId],
      },
    ];
    const ids = (rows: Iterable<unknown>) => [...rows].map((r) => (r as { id: string }).id).sort();
    for (const { label, scope, own } of others) {
      // Unfiltered: only its own shop's rows come back, never shop A's.
      const touched = await withScope(scope, (q) =>
        q.execute(sql`UPDATE uploads SET updated_at = now() RETURNING id`),
      );
      expect(ids(touched), label).toEqual(own);
      const aimed = await withScope(scope, (q) =>
        q.execute(
          sql`UPDATE uploads SET updated_at = now() WHERE shop_id = ${w.shopA.id} RETURNING id`,
        ),
      );
      expect(ids(aimed), label).toEqual([]);
      const moved = await withScope(scope, (q) =>
        q.execute(
          sql`UPDATE shop_gallery SET position = position WHERE shop_id = ${w.shopA.id} RETURNING id`,
        ),
      );
      expect(ids(moved), label).toEqual([]);
      const removed = await withScope(scope, (q) =>
        q.execute(sql`DELETE FROM shop_gallery WHERE shop_id = ${w.shopA.id} RETURNING id`),
      );
      expect(ids(removed), label).toEqual([]);
    }
    const left = await db().select().from(shopGallery).where(eq(shopGallery.shopId, w.shopA.id));
    expect(left.map((g) => g.id)).toEqual([p.galleryA.galleryId]);
  });

  it("[P2-05] C-126 same-shop staff: receipt photos only; shop photos and the gallery are the owner's", async () => {
    const p = w.photos;
    const staffA = await makeUser();
    await makeStaff(w.shopA.id, staffA.id, "staff");
    const scope = mintShopScope({ userId: staffA.id, shopId: w.shopA.id, role: "staff" });
    const ids = (rows: Iterable<unknown>) => [...rows].map((r) => (r as { id: string }).id).sort();

    expect(await visible(scope, "uploads")).toEqual([p.receiptA.uploadId]);
    const shopPhotos = await withScope(scope, (q) =>
      q.execute(sql`UPDATE uploads SET updated_at = now() WHERE purpose <> 'receipt' RETURNING id`),
    );
    expect(ids(shopPhotos)).toEqual([]);
    const unfiltered = await withScope(scope, (q) =>
      q.execute(sql`UPDATE uploads SET updated_at = now() RETURNING id`),
    );
    expect(ids(unfiltered)).toEqual([p.receiptA.uploadId]);
    // A shop photo can't be issued by staff either (the guard passes: a fresh upload; RLS refuses).
    expect(
      await pgCode(() =>
        withScope(scope, (q) =>
          q.insert(uploads).values({
            id: newId(),
            shopId: w.shopA.id,
            requestedBy: staffA.id,
            purpose: "logo",
            contentType: "image/jpeg",
            size: 1000,
            expiresAt: new Date(Date.now() + 5 * 60_000),
          }),
        ),
      ),
    ).toBe("42501");

    // The team reads the gallery; only the owner reorders or removes it.
    expect(await visible(scope, "shop_gallery")).toEqual([p.galleryA.galleryId]);
    const moved = await withScope(scope, (q) =>
      q.execute(sql`UPDATE shop_gallery SET position = position RETURNING id`),
    );
    expect(ids(moved)).toEqual([]);
    const removed = await withScope(scope, (q) =>
      q.execute(sql`DELETE FROM shop_gallery RETURNING id`),
    );
    expect(ids(removed)).toEqual([]);
    const left = await db().select().from(shopGallery).where(eq(shopGallery.shopId, w.shopA.id));
    expect(left.map((g) => g.id)).toEqual([p.galleryA.galleryId]);
  });
});

describe("[P0-20] AC2a and AC4: raw SQL as each role", () => {
  const appUrl = (): string => process.env.DATABASE_URL ?? "";
  const run = async <T>(url: string, fn: (s: postgres.Sql) => Promise<T>): Promise<T> => {
    const client = postgres(url, { max: 1, onnotice: () => {} });
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  };
  const asShopA = (s: postgres.TransactionSql) =>
    s`SELECT set_config('app.scope', 'shop', true), set_config('app.user_id', ${w.ownerA.id}, true),
             set_config('app.shop_id', ${w.shopA.id}, true)`;

  it("the web role cannot read another shop's rows even with raw SQL; with no settings it reads nothing", async () => {
    const shops = await run(appUrl(), (s) =>
      s.begin(async (tx) => {
        await asShopA(tx);
        return tx<{ shop_id: string }[]>`SELECT DISTINCT shop_id::text FROM memberships`;
      }),
    );
    expect(shops.map((r) => r.shop_id)).toEqual([w.shopA.id]);
    const none = await run(
      appUrl(),
      (s) => s<{ n: number }[]>`SELECT count(*)::int AS n FROM memberships`,
    );
    expect(none[0]?.n).toBe(0);
  });

  it("the worker role reads every shop's rows (BYPASSRLS)", async () => {
    const shops = await run(
      process.env.DATABASE_URL_WORKER ?? "",
      (s) => s<{ shop_id: string }[]>`SELECT DISTINCT shop_id::text FROM memberships ORDER BY 1`,
    );
    expect(shops.map((r) => r.shop_id)).toEqual(expect.arrayContaining([w.shopA.id, w.shopB.id]));
  });

  it("FORCE: the table owner (not a superuser) is filtered too; without FORCE it would see everything", async () => {
    const probe = `moz_owner_probe_${String(process.pid)}`;
    const seen: { forced?: string[]; unforced?: number | undefined } = {};
    // Everything below is rolled back: the probe role, the ownership change and NO FORCE.
    const code = await pgCode(() =>
      db().transaction(async (tx) => {
        await tx.execute(
          sql.raw(`CREATE ROLE ${probe} NOLOGIN NOSUPERUSER NOBYPASSRLS IN ROLE moz_app`),
        );
        await tx.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${probe}`));
        await tx.execute(sql.raw(`ALTER TABLE memberships OWNER TO ${probe}`));
        await tx.execute(sql.raw(`SET LOCAL ROLE ${probe}`));
        await tx.execute(
          sql`SELECT set_config('app.scope', 'shop', true), set_config('app.user_id', ${w.ownerA.id}, true), set_config('app.shop_id', ${w.shopA.id}, true)`,
        );
        const forced = await tx.execute<{ shop_id: string }>(
          sql`SELECT DISTINCT shop_id::text FROM memberships`,
        );
        seen.forced = [...forced].map((r) => r.shop_id);
        await tx.execute(sql`ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY`);
        const unforced = await tx.execute<{ n: number }>(
          sql`SELECT count(DISTINCT shop_id)::int AS n FROM memberships`,
        );
        seen.unforced = [...unforced][0]?.n;
        throw Object.assign(new Error("rollback"), { code: "ROLLBACK_OK" });
      }),
    );
    expect(code).toBe("ROLLBACK_OK");
    expect(seen.forced).toEqual([w.shopA.id]);
    expect(seen.unforced).toBeGreaterThanOrEqual(2);
    const [still] = await db().execute<{ forced: boolean }>(
      sql`SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'memberships'`,
    );
    expect(still?.forced).toBe(true);
  });
});

describe("[P0-20] edge cases: settings are transaction-local and a transaction keeps its scope", () => {
  it("a pooled connection never carries the previous transaction's tenant (SET LOCAL only)", async () => {
    const client = postgres(process.env.DATABASE_URL ?? "", { max: 1, onnotice: () => {} });
    try {
      const inside = await client.begin(async (tx) => {
        await tx`SELECT set_config('app.scope', 'shop', true), set_config('app.user_id', ${w.ownerA.id}, true), set_config('app.shop_id', ${w.shopA.id}, true)`;
        return tx<{ n: number }[]>`SELECT count(*)::int AS n FROM memberships`;
      });
      expect(inside[0]?.n).toBe(2);
      // Same single connection, next statement outside that transaction: nothing set, nothing visible.
      const [after] = await client<{ shop: string | null; n: number }[]>`
        SELECT app_shop_id()::text AS shop, (SELECT count(*)::int FROM memberships) AS n`;
      expect(after).toEqual({ shop: null, n: 0 });
    } finally {
      await client.end();
    }
  });

  it("the helper's pool: one scope's settings are gone in the next call under another scope", async () => {
    const { shopA, custA } = scopes();
    for (let i = 0; i < 5; i++) {
      expect(await visible(shopA, "memberships", "shop_id")).toEqual([w.shopA.id, w.shopA.id]);
      expect(await visible(custA, "memberships", "user_id")).toEqual([w.custA.id]);
    }
  });

  it("refuses to run a repository call under one scope inside a transaction opened for another", async () => {
    const { shopA, custA } = scopes();
    await expect(
      transaction(shopA, (tx) => withScope(custA, (q) => q.select().from(memberships), tx)),
    ).rejects.toThrow(/opened for shop scope reused for another scope/);
    await expect(
      withScope(custA, (q) => q.select().from(memberships), {} as never),
    ).rejects.toThrow(/not opened by transaction\(\)/);
  });
});

describe("[P0-20] review fixes: role-bound writes and narrow identity grants", () => {
  it("a staff member can't change their shop's team; a non-owner admin can't change the admin team", async () => {
    const shop = await makeShop({ status: "active" });
    const staffUser = await makeUser();
    await makeStaff(shop.id, staffUser.id, "staff");
    const staff = mintShopScope({ userId: staffUser.id, shopId: shop.id, role: "staff" });
    const promoted = await withScope(staff, (q) =>
      q.update(shopStaff).set({ role: "owner" }).returning({ id: shopStaff.id }),
    );
    expect(promoted).toEqual([]);
    const mod = await makeUser();
    await makeAdmin(mod.id, "moderator");
    const modScope = mintAdminScope({ userId: mod.id, role: "moderator" });
    expect(
      await pgCode(() =>
        withScope(modScope, (q) =>
          q.execute(sql`INSERT INTO admin_members (user_id, role) VALUES (${w.custA.id}, 'owner')`),
        ),
      ),
    ).toBe("42501");
  });

  it("the web role can't read session tokens or account rows, nor change its own email", async () => {
    const { custA } = scopes();
    expect(await pgCode(() => visible(custA, "sessions", "token"))).toBe("42501");
    expect(await pgCode(() => visible(custA, "accounts", "'x'"))).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(custA, (q) => q.execute(sql`UPDATE users SET email = 'x@test.moz.invalid'`)),
      ),
    ).toBe("42501");
  });

  it("audit rows can't name another actor; an outbox row can't claim a higher role", async () => {
    const { custA } = scopes();
    expect(
      await pgCode(() =>
        withScope(custA, (q) =>
          q
            .insert(auditLogs)
            .values({ actorId: w.custB.id, actorRole: "customer", action: "x", entity: "x" }),
        ),
      ),
    ).toBe("42501");
    const shop = await makeShop({ status: "active" });
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "staff");
    const staff = mintShopScope({ userId: u.id, shopId: shop.id, role: "staff" });
    const row = (role: string) => ({
      id: newId(),
      queue: "email",
      jobName: "tenant-probe",
      payload: { v: 1, data: {} },
      scopeKind: "shop",
      scopeUserId: u.id,
      scopeShopId: shop.id,
      scopeRole: role,
    });
    await withScope(staff, (q) => q.insert(outbox).values(row("staff")));
    expect(await pgCode(() => withScope(staff, (q) => q.insert(outbox).values(row("owner"))))).toBe(
      "42501",
    );
  });

  it("feature flags: readable publicly, writable only by an active admin", async () => {
    const { pub, custA } = scopes();
    expect(
      await pgCode(() =>
        withScope(pub, (q) =>
          q.execute(sql`INSERT INTO feature_flags (key, enabled) VALUES ('rls_probe', true)`),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(custA, (q) =>
          q.execute(sql`UPDATE feature_flags SET enabled = true RETURNING key`),
        ),
      ),
    ).toBeUndefined();
    const flags = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM feature_flags WHERE enabled`,
    );
    expect([...flags][0]?.n ?? 0).toBe(0);
  });
});

describe("[P0-20] re-review (0011): admin writes bound to the admin role; definer helpers locked", () => {
  const ADMIN_ROLES = ["owner", "support", "moderator", "finance"] as const;
  async function adminScopeOf(role: (typeof ADMIN_ROLES)[number]): Promise<Scope> {
    const u = await makeUser();
    await makeAdmin(u.id, role);
    return mintAdminScope({ userId: u.id, role });
  }

  it("shop teams and shops: only admin owner/support write; every admin role still reads", async () => {
    for (const role of ADMIN_ROLES) {
      const scope = await adminScopeOf(role);
      const writer = role === "owner" || role === "support";
      const target = await makeUser();
      const shop = await makeShop({ status: "active" });
      const insert = await pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`INSERT INTO shop_staff (id, user_id, shop_id, role) VALUES (${newId()}, ${target.id}, ${shop.id}, 'owner')`,
          ),
        ),
      );
      // P2-04 (0042, design check HIGH 2): no web role inserts team rows any more, admins included; a row comes
      // only from the invite accept definer.
      expect(insert, `${role} insert shop_staff`).toBe("42501");
      const renamed = await withScope(scope, (q) =>
        q.execute<{ id: string }>(
          sql`UPDATE shops SET name = 'renamed' WHERE id = ${shop.id} RETURNING id`,
        ),
      );
      expect([...renamed].length, `${role} update shops`).toBe(writer ? 1 : 0);
      expect(await visible(scope, "shops"), `${role} reads shops`).toContain(shop.id);
      expect(await visible(scope, "shop_staff", "shop_id"), `${role} reads teams`).toContain(
        w.shopA.id,
      );
    }
  });

  it("feature flags: admin owner only; content settings: admin owner and moderator", async () => {
    for (const role of ADMIN_ROLES) {
      const scope = await adminScopeOf(role);
      const flag = await pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`INSERT INTO feature_flags (key, enabled) VALUES (${`probe_${role}_${newId().slice(0, 8)}`}, false)`,
          ),
        ),
      );
      expect(flag, `${role} flag`).toBe(role === "owner" ? undefined : "42501");
      const setting = await pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`INSERT INTO content_settings (key, value) VALUES (${`probe_${role}_${newId().slice(0, 8)}`}, '{}'::jsonb)`,
          ),
        ),
      );
      expect(setting, `${role} content setting`).toBe(
        role === "owner" || role === "moderator" ? undefined : "42501",
      );
    }
  });

  it("every SECURITY DEFINER function: NOLOGIN owner, pinned search_path, no PUBLIC EXECUTE", async () => {
    const fns = await db().execute<{
      name: string;
      canLogin: boolean;
      config: string[] | null;
      publicExec: boolean;
    }>(sql`
      SELECT p.proname AS name, r.rolcanlogin AS "canLogin", p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE')
               OR p.proacl IS NULL
               OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS "publicExec"
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
      WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1`);
    expect([...fns].map((f) => f.name)).toEqual([
      "account_recovery_approve", // P2-13: the second admin's approval (moz_account_recovery)
      "account_recovery_cancel", // P2-13: admin, signed-in customer or the old address's link
      "account_recovery_complete", // P2-13: the worker's login email change past the hold
      "account_recovery_confirm", // P2-13: the new address's link
      "account_recovery_ineligible", // P2-13: who can be recovered (called by the other recovery definers)
      "account_recovery_open", // P2-13: the three proofs, then the request
      "admin_block_moved_team", // P6-01, C-323, temporary T-34: a moved shop's team, staging (moz_account_block)
      "admin_block_user", // P2-13: block + session revoke (moz_account_block)
      "admin_customer_audit", // P2-15 M1: the customer page's meta-free history (moz_audit_customer)
      "admin_email_is_active_admin", // P2-15: the admin invite guard's "already an admin" (moz_admin_team)
      "admin_invite_accept", // P2-15: the admin invitee's accept, moz_auth only (moz_admin_team)
      "admin_invite_mark_credential", // P2-15 (moz_admin_team)
      "admin_invite_mark_enrolled", // P2-15 C-123 (moz_admin_team)
      "admin_invite_preview", // P2-15 (moz_admin_team)
      "admin_lock_other_owners", // P2-15 H1: the last-owner trigger's lock (moz_admin_team)
      "admin_members_cascading", // P2-15 (moz_admin_team)
      "admin_members_keep_an_owner", // P5-14: that trigger itself, so no login role calls its helpers (moz_admin_team)
      "admin_overview", // P2-15 L2: the Overview's aggregates, NULL sections per role (moz_admin_overview)
      "admin_password_reset_open", // P5-14: an admin owner sends a password link, moz_app only (moz_admin_2fa_reset)
      "admin_reset_second_factor", // P2-15 H2: moz_app only (moz_admin_2fa_reset)
      "admin_reset_staff_second_factor", // P5-14: a shop member's reset, no EXECUTE before step B (moz_admin_2fa_reset)
      "admin_team", // P2-15: the Team page's member list, admin owner only (moz_admin_team)
      "admin_team_has_email", // P2-15: the Invite form's friendly message (moz_admin_team)
      "admin_unblock_user", // P2-13 (moz_account_block)
      "admin_view_sessions_end_on_signout", // P2-12 [9]: a deleted auth session ends its view (moz_viewas_end)
      "admin_view_start_allowed", // P2-12 [10]: own live session, no shop membership (guard helper)
      "app_admin_role",
      "app_blocked_between", // P4-01: either customer blocked the other, for policies and read definers (moz_blocks)
      "app_can_manage_offers", // P3-04: owner, or active staff with can_manage_offers (offers RLS + service)
      "app_in_shop",
      "app_is_admin",
      "app_read_shop_id", // P2-12: the team's shop or the view-as shop, for read definers only
      "app_shop_role",
      "app_staff_award_limit",
      "app_viewas_shop_id", // P2-12 [1]: the open view's shop, re-checked per statement
      "audit_actor_names", // P2-15 L5: the Audit log's actor names, owner only, ≤ 50 ids (moz_admin_team)
      "break_glass_forget_devices", // P5-07 E2 LOW-6: the CLI forgets the break-glass trusted devices (moz_admin_2fa_reset)
      "clear_session_signals", // P5-14: the 90-day clean-up of sessions' IP and user agent, worker only (moz_data_request)
      "customer_confirm_adult", // P4-03: the 18+ check, month and year never stored; refusal date only (moz_age)
      "customer_deletion_start", // P5-01: the customer's own deletion start, sessions and codes (moz_deletion_start)
      "customer_erase", // P2-13: the erasure, worker only (moz_erasure)
      "customer_erasure_blocker", // P2-13: who can be erased, the admin's pre-check (moz_erasure)
      "customer_segment_offers", // P3-05: the calling customer's own segment offers (moz_rls, 0067)
      "device_accounts_seen", // P4-08 rule 6: customer sign-ins on one device key, a count, worker only (moz_rls)
      "device_signal_record", // P4-08 C-102: the web role's own in-shop signal, via the upsert (moz_rls)
      "device_signal_record_sign_in", // P4-08 C-102: the identity layer's sign-in signal, moz_auth only (moz_rls)
      "device_signal_upsert", // P4-08 S3: the one writer, input checks and the 50-a-day cap; no EXECUTE (moz_rls)
      "drop_expired_audit_partitions", // P2-13 F2: whole audit months past 24, worker only (moz_partitions)
      "drop_expired_notifications_partitions", // P2-13 C-90: whole months past 12, worker only (moz_partitions)
      "drop_exported_audit_partitions", // P5-07 C-300: the same drop once the export covers the month (moz_partitions)
      "dsar_devices", // P2-13: a DSAR export's sessions, safe columns, worker only (moz_data_request)
      "dsar_sign_in_methods", // P2-13: a DSAR export's sign-in methods, safe columns, worker only
      "dsar_take_download", // P2-13: one download of a ready DSAR export (moz_data_request)
      "ensure_audit_partitions", // P2-13 F2: audit months ahead, worker only (moz_partitions)
      "ensure_notifications_partitions",
      "failed_job_request", // P2-15 M6: an admin owner's retry / discard of one dead letter (moz_ops_admin)
      "failed_jobs_discard_like", // fix-qa-1212 M7: the bulk discard, ≤ the step-up's count, ≤ 500 (moz_ops_admin)
      "failed_jobs_like", // fix-qa-1212 M7: how many file-job dead letters match an example, admin owner (moz_ops_admin)
      "failed_jobs_page", // P2-15: the System page's dead letters, admin owner only (moz_ops_admin)
      "file_jobs_failed", // fix-qa-1212: which file refs' newest job dead-lettered, per-job roles, ≤ 20 (moz_file_state)
      "forfeit_own_left_progress",
      "game_board", // P4-07: a shop's weekly board for its members: rank, display, score, mine (moz_game_board)
      "game_profiles_raise_best", // P4-07 trigger: the best score rises beside a scored game (moz_game)
      "game_session_begin", // P4-07 MUST 1/3: a start's membership, eligibility, snapshot; supersede (moz_game)
      "game_session_void", // P4-08 C-307: a scored game off the board, best recomputed, worker only (moz_game)
      "is_break_glass_user", // P5-07 E2 MED-1: the credential seal's break-glass lookup (moz_admin_team)
      "listing_admit", // P4-01: the 3-active, daily and 18+ walls for a listing insert or renew (moz_listing)
      "listing_category_in_use", // P4-09: pending/active listing counts per slug, admin owner/moderator, ≤ 30 slugs (moz_listing)
      "listing_feed_near", // P4-01 E: live listings near a district centre, ids and metres only (moz_listing)
      "listing_feed_search", // P4-01 E: live listings matching an escaped pattern, ids only (moz_listing)
      "listing_photo_variants", // P4-01 E: live listings' photo variants (moz_listing)
      "listing_public_state", // P4-01 E: 'live' / 'ended' / NULL for a non-owner's listing page (moz_listing)
      "listing_reveal", // P4-03: the reveal's walls, the 20-a-day count and its log; the sealed number for ok (moz_reveal)
      "listing_seller_by_code", // P4-01 E: a profile's seller by public code (moz_listing)
      "listing_seller_open", // P4-01 E: the seller's account isn't blocked or erased, for policies (moz_listing)
      "listing_sellers", // P4-01 E: sellers' code, first name, initial, member since (moz_listing)
      "listings_enqueue", // P4-04 trigger: a held listing opens or joins its queue item; edits raise its version (moz_moderation)
      "lock_claim_offer", // P3-06: the confirming team's lock on a claim's offer, true while it's live (moz_rls, 0068)
      "lock_feedback_account", // P3-A close: KEY SHARE on a feedback author's users row against erasure (moz_rls, 0085)
      "lock_own_account", // P2-16 K: a customer's own users row, KEY SHARE, against erasure (moz_rls, 0113)
      "marketplace_block_target", // P4-01 E: the user a customer's block names, never themself (moz_listing)
      "moderation_appeal", // P4-04: the seller's one appeal per action, within 30 days (moz_moderation)
      "moderation_appeal_decide", // P4-04: a different moderator grants or denies; strikes, suspension, restore (moz_moderation)
      "moderation_decide", // P4-04: a moderator's decision; strikes and the automatic suspension (moz_moderation)
      "moderation_open_on_sight", // P4-04 D11: a moderator opens a listing or seller without a report (moz_moderation)
      "moderation_own_actions", // P4-04: the seller's actions against them, never the moderator (moz_moderation)
      "moderation_report", // P4-04: a report and its open item, per scope and target state (moz_moderation)
      "offer_banner_variants", // P3-05: live offers' public image variants (moz_rls, 0067)
      "offer_claims_count", // P3-06 trigger: one claim adds 1 to claimed_count (moz_rls, 0068)
      "offer_claims_insert_guard", // P3-06 trigger: locks the offer, then every claim rule (moz_rls, 0068)
      "offer_feed_featured", // P3-13: running slots' shop ids for the Featured block, never payments (moz_rls, 0091)
      "offer_feed_near", // P3-05: listed shops near a point, ids and metres only (moz_rls, 0067)
      "offer_feed_search", // P3-05: live offers matching an escaped pattern, ids only (moz_rls, 0067)
      "own_blocked_sellers", // P4-01 E: the caller's blocks for Me (moz_listing)
      "owner_invite_plan",
      "password_reset_complete", // P5-14: the new password, the link's end and every session's, moz_auth (moz_admin_2fa_reset)
      "password_reset_hold", // P5-14: a recent reset holds invites back, moz_auth and the invites' definers (moz_admin_2fa_reset)
      "password_reset_live", // P5-14: is a link usable, before the slow checks, moz_auth (moz_admin_2fa_reset)
      "password_reset_mailed", // P5-14: a provider took the mail, older links end, moz_worker (moz_admin_2fa_reset)
      "password_reset_open", // P5-14: a person asks for a link; the caps, moz_auth (moz_admin_2fa_reset)
      "password_reset_token", // P5-14: the mail job's token, 30 minutes, moz_worker (moz_admin_2fa_reset)
      "private_offer_flags_enqueue", // P4-04 trigger: a private offer flag opens its queue item (moz_moderation)
      "push_subscription_move", // P3-07 MUST 6: the same browser's subscription to the signed-in user (moz_push)
      "record_backup_heartbeat",
      "record_backup_metric",
      "record_host_heartbeat",
      "record_host_metric",
      "record_nfc_arrival",
      "referral_attribute", // P3-11: the caller's new membership's referral from an invite code (moz_referral)
      "resolve_nfc_tag", // P2-14: a tag's public ID → its shop's code for `/t/<id>` (moz_rls, 0063)
      "restore_shop_plan", // P2-12 C-144: a suspended shop's plan dates for its restore (0061)
      "restore_shop_rewards", // P2-12 C-109 (moz_reward_pause)
      "reveal_member_phone",
      "review_content_clean", // W7: what a Play reviewer left, fixed ids, worker only (moz_deletion_start)
      "review_content_refresh", // W7: the review account's dated content, fixed ids, worker only (moz_deletion_start)
      "review_photo_enqueue", // W7 trigger: the review customer's new listing photo opens its queue item (moz_moderation)
      "review_report_subject", // 0169: a report's subject id for the review account's seal; moz_moderation only
      "revoke_sessions_on_privilege_change",
      "shared_device_sessions",
      "shared_device_signals", // P4-08 rule 4: shared device keys and those seen outside the shop, counts only (moz_rls)
      "shop_customer_directory",
      "shop_customer_segment_counts",
      "shop_happy_hours", // P3-09: happy hours of listed shops for visitors and customers (0106)
      "shop_lock_other_owners",
      "shop_member_account_open",
      "shop_member_by_member_id",
      "shop_member_cards",
      "shop_members_by_phone_hash",
      "shop_repeat_visitors",
      "shop_reward_preview",
      "shop_staff_cascading",
      "shop_staff_keep_an_owner", // P5-14: the last-owner trigger itself, so no login role calls its helpers (moz_invite)
      "shop_team",
      "staff_invite_accept",
      "staff_invite_mark_credential",
      "staff_invite_mark_enrolled",
      "staff_invite_preview",
    ]);
    for (const f of fns) {
      expect(f.canLogin, `${f.name} owner can log in`).toBe(false);
      expect(f.config ?? [], `${f.name} search_path`).toContain(
        "search_path=pg_catalog, public, pg_temp",
      );
      expect(f.publicExec, `${f.name} PUBLIC EXECUTE`).toBe(false);
    }
  });

  it("an outbox row of a shop/admin scope must carry its role (no NULL role)", async () => {
    const shop = await makeShop({ status: "active" });
    const u = await makeUser();
    await makeStaff(shop.id, u.id, "staff");
    // A shop scope whose user is not actually on the team: app_shop_role() is NULL.
    const outsider = await makeUser();
    const fake = mintShopScope({ userId: outsider.id, shopId: shop.id, role: "staff" });
    expect(
      await pgCode(() =>
        withScope(fake, (q) =>
          q.insert(outbox).values({
            id: newId(),
            queue: "email",
            jobName: "tenant-probe",
            payload: { v: 1, data: {} },
            scopeKind: "shop",
            scopeUserId: outsider.id,
            scopeShopId: shop.id,
            scopeRole: null,
          }),
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P0-20] C-29: the web role may only append to the outbox", () => {
  it("cannot read, complete or delete an outbox row", async () => {
    const { custA, shopA } = scopes();
    expect(await pgCode(() => withScope(custA, (q) => q.select().from(outbox)))).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(shopA, (q) => q.update(outbox).set({ completedAt: new Date() })),
      ),
    ).toBe("42501");
    expect(await pgCode(() => withScope(shopA, (q) => q.delete(outbox)))).toBe("42501");
  });

  it("can append a row only with its own real scope (C-30: a forged origin is refused)", async () => {
    const { custA } = scopes();
    const base = { queue: "email", jobName: "tenant-probe", payload: { v: 1, data: {} } };
    const own = {
      scopeKind: "customer",
      scopeUserId: w.custA.id,
      scopeShopId: null,
      scopeRole: null,
    };
    await withScope(custA, (q) => q.insert(outbox).values({ id: newId(), ...base, ...own }));
    for (const forged of [
      { ...own, scopeUserId: w.custB.id },
      { ...own, scopeKind: "shop", scopeShopId: w.shopA.id },
      { ...own, scopeKind: "system", scopeUserId: null },
    ]) {
      expect(
        await pgCode(() =>
          withScope(custA, (q) => q.insert(outbox).values({ id: newId(), ...base, ...forged })),
        ),
        JSON.stringify(forged),
      ).toBe("42501");
    }
  });
});

describe("[P0-20] AC4: cross-shop sweeps run as moz_worker and are audit-logged", () => {
  // Oldest first: each run writes its row in its own transaction, so `at` orders them.
  const sweepAudits = () =>
    db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "system.sweep"))
      .orderBy(auditLogs.at, auditLogs.id);

  it("a sweep that changed rows writes one audit row; an empty sweep writes none", async () => {
    await db().delete(outbox);
    const before = (await sweepAudits()).length;
    await sweepOutbox({ dispatch: async () => undefined });
    expect(await sweepAudits()).toHaveLength(before);
    const old = new Date(Date.now() - 8 * 86_400_000);
    await db()
      .insert(outbox)
      .values({
        id: newId(),
        queue: "email",
        jobName: "staff-lockout",
        payload: { v: 1, data: {} },
        createdAt: old,
        dispatchedAt: old,
        completedAt: old,
      });
    const res = await sweepOutbox({ dispatch: async () => undefined });
    expect(res.pruned).toBe(1);
    const rows = await sweepAudits();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({
      actorId: null,
      actorRole: "system",
      entity: "outbox",
      meta: { job: "outbox-sweep", pruned: 1, redispatched: 0, stale: 0 },
    });
  });

  it("every replay run is audited, dry runs too", async () => {
    await replayOutbox(new Date(Date.now() - 60_000), { dryRun: true });
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "system.replay"))
      .orderBy(sql`${auditLogs.at} DESC`)
      .limit(1);
    expect(row).toMatchObject({ actorRole: "system", meta: { dryRun: true, replayed: 0 } });
  });

  it("security review M2 (P1-C close): the P1 sweeps (requests, points expiry) audit a run that changed rows, as the system", async () => {
    const before = (await sweepAudits()).length;
    // Nothing changed: no row (most nights).
    await timedSweep("requests-expire", async () => ({ expired: 0 }));
    await timedSweep("points-expiry", async () => ({ ...EMPTY_EXPIRY_RUN, checked: 40 }));
    expect(await sweepAudits()).toHaveLength(before);
    await timedSweep("requests-expire", async () => ({ expired: 2 }));
    await timedSweep("requests-remind", async () => ({ reminded: 1 }));
    await timedSweep("points-expiry", async () => ({
      ...EMPTY_EXPIRY_RUN,
      checked: 40,
      warned7: 1,
    }));
    const rows = (await sweepAudits()).slice(before);
    expect(rows).toEqual([
      expect.objectContaining({
        actorId: null,
        actorRole: "system",
        entity: "point_requests",
        meta: { job: "requests-expire", expired: 2 },
      }),
      expect.objectContaining({
        actorRole: "system",
        entity: "point_requests",
        meta: { job: "requests-remind", reminded: 1 },
      }),
      expect.objectContaining({
        actorRole: "system",
        entity: "memberships",
        meta: { job: "points-expiry", ...EMPTY_EXPIRY_RUN, checked: 40, warned7: 1 },
      }),
    ]);
  });

  it("systemScope is the worker role: it sees every tenant's rows", async () => {
    const all = await withScope(systemScope("test: cross-shop sweep probe"), (q) =>
      q.select({ shopId: memberships.shopId }).from(memberships),
    );
    expect(all.map((r) => r.shopId)).toEqual(expect.arrayContaining([w.shopA.id, w.shopB.id]));
  });
});
