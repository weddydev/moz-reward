import "server-only";
/**
 * Test data factories (TESTING §6). Used by integration tests and the test-only seeding API
 * (`/api/test/*`, APP_ENV=test only). Every factory builds exactly what it is asked for, with
 * unique, obviously fake data (never real personal data).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { ShopCode, ShopId } from "@/lib/brand";
import { generateMemberId, generateShopCode, withUniqueCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import { type HappyHours, happyHoursToStored } from "@/lib/loyalty/happy-hour";
import { type ProgrammeRules, TEMPLATES } from "@/lib/loyalty/programme";
import { addDays, londonDate } from "@/lib/time";
import { hashPassword } from "@/server/auth/password";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  adminMembers,
  customerProfiles,
  featureFlags,
  happyHourNotices,
  loyaltyPrograms,
  marketingConsents,
  memberships,
  offers,
  passkeys,
  opsSnapshot,
  plans,
  pointRequests,
  sessions,
  shopClosures,
  shopHours,
  shopNotices,
  shopStaff,
  shops,
  uploads,
  users,
} from "@/server/db/schema";
import { QUEUE_NAMES } from "@/server/jobs/registry";
import type { HealthSnapshot } from "@/server/ops/health-rules";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";

export type UserRow = typeof users.$inferSelect;
export type ShopRow = typeof shops.$inferSelect;
type AdminRole = (typeof adminMembers.$inferInsert)["role"];
type StaffRole = NonNullable<(typeof shopStaff.$inferInsert)["role"]>;

export const TEST_PASSWORD = "correct-horse-battery-staple-42";
const uniq = (): string => newId().slice(-12);

/** Unique, obviously fake email (the `.invalid` TLD can never be delivered). */
export const fakeEmail = (label = "user"): string => `${label}.${uniq()}@test.moz.invalid`;

export async function makeUser(
  over: { email?: string; name?: string; password?: string | null } = {},
): Promise<UserRow> {
  const [user] = await db()
    .insert(users)
    .values({
      email: (over.email ?? fakeEmail()).toLowerCase(),
      name: over.name ?? "Test User",
      emailVerified: true,
    })
    .returning();
  if (!user) throw new Error("makeUser: insert returned no row");
  if (over.password !== null) {
    await db()
      .insert(accounts)
      .values({
        userId: user.id,
        providerId: "credential",
        accountId: user.id,
        password: await hashPassword(over.password ?? TEST_PASSWORD),
      });
  }
  return user;
}

export async function makeCustomerProfile(
  userId: string,
  over: Partial<typeof customerProfiles.$inferInsert> = {},
): Promise<typeof customerProfiles.$inferSelect> {
  return withUniqueCode(async (memberId) => {
    const [row] = await db()
      .insert(customerProfiles)
      .values({ userId, fullName: "Aisha Khan", memberId, ...over })
      .returning();
    if (!row) throw new Error("makeCustomerProfile: no row");
    return row;
  }, generateMemberId);
}

/**
 * P2-03: give a customer a phone number the way the join flow stores it: sealed with the field keys (bound to the
 * user) and its blind index, so the Customers page can find it by phone search and reveal it.
 */
export async function setCustomerPhone(userId: string, phoneE164: string): Promise<void> {
  const sealed = sealField(fieldKeyring(), phoneE164, profilePhoneContext(userId));
  await db()
    .update(customerProfiles)
    .set({
      phoneEnc: sealed.ciphertext,
      phoneKeyId: sealed.keyId,
      phoneHash: phoneBlindIndex(phoneE164),
    })
    .where(eq(customerProfiles.userId, userId));
}

/** Never `ZZ…`: those codes are the load seed's, and the shop move refuses them (about 1 random code in 1,000). */
export function realShopCode(draw: typeof generateShopCode = generateShopCode): ShopCode {
  let code = draw();
  while (code.startsWith("ZZ")) code = draw();
  return code;
}

export async function makeShop(over: Partial<typeof shops.$inferInsert> = {}): Promise<ShopRow> {
  return withUniqueCode(async (shopCode) => {
    const [row] = await db()
      .insert(shops)
      .values({
        slug: `shop-${uniq()}`,
        shopCode,
        name: "Brew & Bloom Café",
        category: "cafe",
        status: "active",
        ...over,
      })
      .returning();
    if (!row) throw new Error("makeShop: no row");
    return row;
  }, realShopCode);
}

/**
 * P2-10 (journey 11's test clock): gives a shop a plan, or sets its expiry to any day, earlier included (an upsert
 * on the one plan per shop). `expiresOn` is a UK day; the expiry counts as set (and the plan as started) `setOn`,
 * default 30 days before it, so all three reminders lie ahead. Lifetime has no expiry (the plans CHECK).
 * `plans_guard` lets a real expiry move only later, so this turns it off **inside its own transaction** (Postgres
 * DDL is transactional: no other session ever sees the guard off; the table lock lasts this one statement).
 */
export async function setShopPlan(
  shopId: ShopId,
  plan: { type: "monthly"; expiresOn: string; setOn?: string } | { type: "lifetime" },
): Promise<void> {
  const expiresOn = plan.type === "monthly" ? plan.expiresOn : null;
  const setOn =
    plan.type === "monthly" ? (plan.setOn ?? addDays(plan.expiresOn, -30)) : londonDate(new Date());
  await db().transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE plans DISABLE TRIGGER plans_guard`);
    await tx
      .insert(plans)
      .values({ shopId, type: plan.type, startsOn: setOn, expiresOn, expirySetOn: setOn })
      .onConflictDoUpdate({
        target: plans.shopId,
        set: { type: plan.type, startsOn: setOn, expiresOn, expirySetOn: setOn },
      });
    await tx.execute(sql`ALTER TABLE plans ENABLE TRIGGER plans_guard`);
  });
}

/** Moves an existing shop to another state (P1-04: a shop suspended while a customer has the join sheet open). */
export async function setShopStatus(shopId: ShopId, status: ShopRow["status"]): Promise<void> {
  const rows = await db()
    .update(shops)
    .set({ status })
    .where(eq(shops.id, shopId))
    .returning({ id: shops.id });
  if (rows.length !== 1) throw new Error("setShopStatus: no such shop");
}

/**
 * A shop's loyalty programme, version 1 (P1-07): the Café classic template with the given ingot size, in
 * force since 1 Jan 2026. `createdBy` is a random id (no FK; P1-05).
 */
/** DESIGN §15 sample data: "Free coffee & cake", milestones at 25/50 and a mystery at 75 (P1-08 E2E). */
export const SAMPLE_PROGRAMME: Partial<ProgrammeRules> = {
  mainReward: { text: "Free coffee & cake" },
  milestones: [
    { percent: 25, reward: "Bonus 50 gold", isMystery: false },
    { percent: 50, reward: "Free pastry", isMystery: false },
    { percent: 75, reward: "Secret brownie", isMystery: true },
  ],
};

export async function makeProgramme(
  shopId: string,
  ingotSize = 1_000,
  /** P3-09: `happyHours` too (the windows in force from 1 Jan 2026). */
  over: Partial<ProgrammeRules> & { happyHours?: HappyHours } = {},
): Promise<void> {
  const at = new Date("2026-01-01T00:00:00Z");
  const { happyHours, ...rules } = over;
  await db()
    .insert(loyaltyPrograms)
    .values({
      shopId,
      version: 1,
      ...TEMPLATES.cafe.rules,
      ...rules,
      ...(happyHours ? { happyHours: happyHoursToStored(happyHours) } : {}),
      ingotSize,
      activeFrom: at,
      rewardsFrom: at,
      createdBy: newId(),
    });
}

/**
 * P3-09: a happy-hour start notice going out now with its `shop_notices` slot (the cap trigger wants the notice row
 * first, `sending`, counting at its send time). For tests that need a shop's notice quota used by a happy hour.
 */
export async function makeHappyHourNotice(shopId: string, at: Date = new Date()): Promise<string> {
  const id = newId();
  await db().transaction(async (tx) => {
    await tx.insert(happyHourNotices).values({
      id,
      shopId,
      startsAt: new Date(at.getTime() - 60_000),
      endsAt: new Date(at.getTime() + 60 * 60_000),
      percent: 200,
      sendAt: at,
      status: "sending",
    });
    await tx.insert(shopNotices).values({ shopId, kind: "happy_hour", refId: id, countsAt: at });
  });
  return id;
}

/** Opening hours (ISO weekday 1–7, "HH:MM") and closure dates for a shop (P1-01/P1-02). */
export async function makeShopHours(
  shopId: string,
  hours: { weekday: number; opens: string; closes: string }[],
  closures: { date: string; note?: string }[] = [],
): Promise<void> {
  if (hours.length)
    await db()
      .insert(shopHours)
      .values(hours.map((h) => ({ shopId, ...h })));
  if (closures.length) {
    await db()
      .insert(shopClosures)
      .values(closures.map((c) => ({ shopId, date: c.date, note: c.note ?? null })));
  }
}

export async function makeStaff(
  shopId: string,
  userId: string,
  role: StaffRole = "staff",
  over: Partial<typeof shopStaff.$inferInsert> = {},
): Promise<typeof shopStaff.$inferSelect> {
  const [row] = await db()
    .insert(shopStaff)
    .values({ shopId, userId, role, perAwardLimit: role === "staff" ? 200 : null, ...over })
    .returning();
  if (!row) throw new Error("makeStaff: no row");
  return row;
}

/**
 * An admin member. An **owner** also gets a placeholder passkey by default (P5-07 rule: an owner without one reaches
 * only the enrolment page), as a real owner has one; `{ passkey: false }` leaves the owner without, to test that
 * gate. The placeholder can never verify (its key is not a real COSE key and no private key exists).
 */
/**
 * P5-07 step E: makes `userId` the environment's one sealed break-glass owner (no passkey), replacing any earlier one
 * (the owner connection may; the seal refuses web and definer roles). E2E runs it in one project only.
 */
export async function makeBreakGlass(userId: string): Promise<void> {
  await db().delete(adminMembers).where(eq(adminMembers.breakGlass, true));
  await makeAdmin(userId, "owner", { breakGlass: true }, { passkey: false });
}

export async function makeAdmin(
  userId: string,
  role: AdminRole,
  over: Partial<typeof adminMembers.$inferInsert> = {},
  opts: { passkey?: boolean } = {},
): Promise<typeof adminMembers.$inferSelect> {
  const [row] = await db()
    .insert(adminMembers)
    .values({ userId, role, ...over })
    .returning();
  if (!row) throw new Error("makeAdmin: no row");
  if (role === "owner" && opts.passkey !== false) await makePlaceholderPasskey(userId);
  return row;
}

/** P5-07 E2E: an account with no passkey (the admin owner gate's enrolment state). */
export async function removeUserPasskeys(userId: string): Promise<void> {
  await db().delete(passkeys).where(eq(passkeys.userId, userId));
}

/**
 * A passkey row that satisfies the owner rule and can never sign anything (see `makeAdmin`). Also for an active team
 * member in HTTP sign-in tests: they need a second factor to get any session (P5-14 rule 4), and with only a passkey
 * the right password answers with a password-only session, no code step.
 */
export async function makePlaceholderPasskey(userId: string): Promise<string> {
  const id = newId();
  await db()
    .insert(passkeys)
    .values({
      id,
      userId,
      name: "Test passkey",
      publicKey: Buffer.from("placeholder-not-a-cose-key").toString("base64"),
      credentialID: `test-${id}`,
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      transports: "internal",
      createdAt: new Date(),
    });
  return id;
}

export async function makeMembership(
  userId: string,
  shopId: string,
  over: Partial<typeof memberships.$inferInsert> = {},
): Promise<typeof memberships.$inferSelect> {
  return db().transaction(async (tx) => {
    const [row] = await tx
      .insert(memberships)
      .values({ userId, shopId, ...over })
      .returning();
    if (!row) throw new Error("makeMembership: no row");
    // A yes or no needs its consent record in the same transaction (0020).
    if (row.marketingOptIn !== null) {
      await tx.insert(marketingConsents).values({
        membershipId: row.id,
        userId,
        shopId,
        optedIn: row.marketingOptIn,
        source: "join",
        wordingVersion: "test",
        wordingHash: "0".repeat(64),
      });
    }
    return row;
  });
}

export async function makeFeatureFlag(
  key: string,
  enabled = false,
): Promise<typeof featureFlags.$inferSelect> {
  const [row] = await db().insert(featureFlags).values({ key, enabled }).returning();
  if (!row) throw new Error("makeFeatureFlag: no row");
  return row;
}

export const ACTOR_ROLES = [
  "customer",
  "staff",
  "owner",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

/** Builds a ready-to-use actor for a role: user (+ profile/shop/staff/admin rows as needed). */
export async function makeActor(
  role: ActorRole,
  /** `profile: false`: a customer who has never joined a shop (no profile yet; P1-04 join sheet). */
  opts: {
    shopId?: string;
    profile?: boolean;
    perAwardLimit?: number;
    /** P2-13: an admin whose `admin_members` row is this many days old (recovery approvals need ≥ 7 days). */
    adminAgeDays?: number;
  } = {},
): Promise<{ user: UserRow; shopId: string | null; shopCode: string | null }> {
  const user = await makeUser({
    email: fakeEmail(role),
    name: `Test ${role}`,
    password: role === "customer" ? null : TEST_PASSWORD,
  });
  switch (role) {
    case "customer":
      if (opts.profile !== false) await makeCustomerProfile(user.id);
      return { user, shopId: null, shopCode: null };
    case "staff":
    case "owner": {
      // shopCode is known only for a shop created here (null when the caller passed shopId).
      const shop = opts.shopId ? null : await makeShop();
      const shopId = opts.shopId ?? shop?.id ?? "";
      // P1-12: a staff member's per-award limit (gold); above it an approval goes to the owner.
      await makeStaff(
        shopId,
        user.id,
        role,
        opts.perAwardLimit === undefined ? {} : { perAwardLimit: opts.perAwardLimit },
      );
      return { user, shopId, shopCode: shop?.shopCode ?? null };
    }
    case "admin_owner":
    case "admin_support":
    case "admin_moderator":
    case "admin_finance":
      await makeAdmin(
        user.id,
        role.slice("admin_".length) as AdminRole,
        opts.adminAgeDays === undefined
          ? {}
          : { createdAt: new Date(Date.now() - opts.adminAgeDays * 86_400_000) },
      );
      return { user, shopId: null, shopCode: null };
    default: {
      const unreachable: never = role;
      throw new Error(`Unknown role ${String(unreachable)}`);
    }
  }
}

/**
 * Marks a test session as MFA-verified, exactly like a real TOTP sign-in would. The session create hook in
 * auth.ts keeps forcing mfaVerified=false for any non-MFA path, so production can never be tricked into it;
 * only the 404-gated test API calls this.
 */
export async function markSessionMfaVerified(token: string): Promise<void> {
  await db().update(sessions).set({ mfaVerified: true }).where(eq(sessions.token, token));
}

/**
 * Moves a user's sessions back in time (P0-19 conformance): `createdAgoMs` sets the sign-in moment (role
 * limits are absolute from it); `expiresInMs` sets the row's expiry (customer idle limit, refresh window).
 */
export async function ageUserSessions(
  userId: string,
  opts: { createdAgoMs?: number | undefined; expiresInMs?: number | undefined },
): Promise<void> {
  const now = Date.now();
  await db()
    .update(sessions)
    .set({
      ...(opts.createdAgoMs === undefined ? {} : { createdAt: new Date(now - opts.createdAgoMs) }),
      ...(opts.expiresInMs === undefined ? {} : { expiresAt: new Date(now + opts.expiresInMs) }),
    })
    .where(eq(sessions.userId, userId));
}

/** The client addresses recorded on a user's sessions (P0-19 conformance: the proxy's, never a spoofed one). */
export async function userSessionIps(userId: string): Promise<Array<string | null>> {
  const rows = await db()
    .select({ ip: sessions.ipAddress })
    .from(sessions)
    .where(eq(sessions.userId, userId));
  return rows.map((r) => r.ip);
}

/**
 * P0-13: a realistic health snapshot for the System page in E2E (the web process has no worker pool, so the
 * monitor itself can't run there; integration tests cover the real tick).
 */
export async function makeOpsSnapshot(now = new Date()): Promise<HealthSnapshot> {
  const ago = (sec: number): string => new Date(now.getTime() - sec * 1000).toISOString();
  const snapshot: HealthSnapshot = {
    takenAt: now.toISOString(),
    db: { ok: true, ms: 4, sizeBytes: 48 * 1024 * 1024 },
    redis: { ok: true, ms: 1, usedMemoryBytes: null, maxMemoryBytes: null },
    cache: { ok: true, ms: 1 },
    scheduler: { lastRunAt: ago(25), uptimeSec: 3600 },
    queues: QUEUE_NAMES.map((name) => ({
      name,
      waiting: name === "email" ? 3 : 0,
      active: name === "email" ? 1 : 0,
      delayed: 0,
      failed: 0,
      lagSec: name === "email" ? 75 : 0,
    })),
    outbox: { pending: 2, oldestAgeSec: 14 },
    failedJobs: { unresolved: 1, recent: 0 },
    disk: { path: "/", usedPct: 41 },
    backups: {
      enabled: false,
      lastDumpAt: null,
      lastWalAt: null,
      lastWalFailedAt: null,
      lastRestoreDrillAt: null,
      lastDumpFailedAt: null,
      lastRestoreDrillFailedAt: null,
      lastBaseAt: null,
      lastBaseFailedAt: null,
      archiveOff: false,
      storageBytes: null,
      storageBudgetBytes: 2_000_000_000,
      keyExpiresAt: null,
    },
    originFirewall: { enabled: false, lastOkAt: null, lastFailedAt: null },
    synthetic: { enabled: false, lastOkAt: null, lastFailedAt: null },
    demoSignIn: { lastOkAt: null, lastFailedAt: null },
    email: { sentToday: 12, cap: 400 },
    emailResend: { sent: 8, cap: 100 },
    emailMonth: { sent: 240, cap: 3000 },
    sentry: { sentThisMonth: 3, quota: 5000 },
    providers: {
      r2: {
        checkedAt: null,
        storageBytes: null,
        storageCap: 10_000_000_000,
        classA: null,
        classACap: 1_000_000,
        classB: null,
        classBCap: 10_000_000,
      },
      uptime: { checkedAt: null, monitors: null, cap: 50 },
    },
    sse: { connections: null },
    partitions: { notificationsMonthsAhead: null, auditMonthsAhead: null },
    sweeps: [],
  };
  await db()
    .insert(opsSnapshot)
    .values({ id: 1, takenAt: now, data: snapshot })
    .onConflictDoUpdate({ target: opsSnapshot.id, set: { takenAt: now, data: snapshot } });
  return snapshot;
}

/** P1-11: a user's points requests, oldest first (E2E: one request per double tap). */
export async function userPointRequests(
  userId: string,
): Promise<Array<{ id: string; shopId: string; status: string }>> {
  return db()
    .select({ id: pointRequests.id, shopId: pointRequests.shopId, status: pointRequests.status })
    .from(pointRequests)
    .where(eq(pointRequests.userId, userId))
    .orderBy(pointRequests.requestedAt);
}

/**
 * P1-11: closes the user's open request at a shop as the expiry job would (E2E: the web process has no worker
 * pool, and the job itself is covered by tests/integration/point-requests.test.ts).
 */
export async function expireOpenRequests(userId: string, shopId: string): Promise<string[]> {
  const rows = await db()
    .update(pointRequests)
    .set({ status: "expired", decidedAt: new Date() })
    .where(
      and(
        eq(pointRequests.userId, userId),
        eq(pointRequests.shopId, shopId),
        inArray(pointRequests.status, ["pending", "awaiting_owner"]),
      ),
    )
    .returning({ id: pointRequests.id });
  return rows.map((r) => r.id);
}

/** A processed `offer_banner` image of a shop, as the image job leaves it. */
export async function makeOfferBanner(shopId: string): Promise<string> {
  const id = newId();
  const at = new Date();
  await db()
    .insert(uploads)
    .values({
      id,
      shopId,
      purpose: "offer_banner",
      contentType: "image/png",
      size: 1_000,
      status: "ready",
      expiresAt: at,
      etag: '"e"',
      submittedAt: at,
      processedAt: at,
      variants: [{ format: "webp", width: 1280, height: 720, key: `public/shops/${id}/b.webp` }],
    });
  return id;
}

/** A live shop offer for everyone, started yesterday and ending in 5 days (P3-05). Returns its id. */
export async function makeOffer(
  shopId: string,
  over: Partial<typeof offers.$inferInsert> = {},
): Promise<string> {
  const id = newId();
  const day = 86_400_000;
  await db()
    .insert(offers)
    .values({
      id,
      shopId,
      kind: "shop",
      status: "live",
      title: "Free cookie",
      description: "Any hot drink.",
      bannerUploadId: over.bannerUploadId ?? (await makeOfferBanner(shopId)),
      startsAt: new Date(Date.now() - day),
      endsAt: new Date(Date.now() + 5 * day),
      ...over,
    });
  return id;
}
