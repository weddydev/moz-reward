import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { playerDayId } from "@/lib/fraud/entity";
import { boardName } from "@/lib/game/board";
import { GAME_PLATFORM_DEFAULTS } from "@/lib/game/rewards";
import { newId } from "@/lib/id";
import { londonWeekStart } from "@/lib/time";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  customerProfiles,
  featureFlags,
  fraudFlags,
  gamePlatformSettings,
  gameProfiles,
  gameRewardSettings,
  gameSessions,
  memberships,
  users,
} from "@/server/db/schema";
import { runSeed } from "@/server/db/seed";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { flagGameScoreJob } from "@/server/jobs/game-flag";
import { withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { runRetention } from "@/server/services/retention-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { clearOfUkMidnight, todayAgo } from "../support/uk-clock";

/**
 * P4-07 step C: the database walls of Stack the Gold rewards and boards (migration 0121; plan docs/plans/p4-07.md
 * §2, design check 10 Dec MUST 1–3). The service and worker on top come in step D.
 */

type Shop = Awaited<ReturnType<typeof makeShop>>;
type Started = {
  id: string;
  membershipId: string | null;
  seed: number;
  eligible: boolean;
  eligibleSlot: number | null;
  threshold: number | null;
  bonusGold: number | null;
  status: string;
  /** Raw SQL returns the time as text. */
  startedAt: string;
  ukDay: string;
  weekStart: string;
};

const SYSTEM = systemScope("game db tests");
const MONTH = 30 * 86_400_000;
const HASH = sql`decode(repeat('ab', 32), 'hex')`;

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function customer(profile: Partial<typeof customerProfiles.$inferInsert> | null = {}) {
  const user = await makeUser();
  if (profile) await makeCustomerProfile(user.id, profile);
  return { id: user.id, scope: mintCustomerScope({ userId: user.id }) };
}
type Customer = Awaited<ReturnType<typeof customer>>;

async function member(shop: Shop, profile: Partial<typeof customerProfiles.$inferInsert> = {}) {
  const c = await customer(profile);
  const m = await makeMembership(c.id, shop.id);
  return { ...c, membershipId: m.id };
}

async function owner(shop: Shop) {
  const u = await makeUser();
  await makeStaff(shop.id, u.id, "owner");
  return mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" });
}

async function admin(role: "owner" | "support" = "owner") {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return { id: u.id, scope: mintAdminScope({ userId: u.id, role }) };
}

const setRewardsFlag = (enabled: boolean) =>
  db()
    .insert(featureFlags)
    .values({ key: "game_rewards", enabled, description: "test" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });

const rewardsOn = (shop: Shop, threshold = 20, bonusGold = 10) =>
  db().insert(gameRewardSettings).values({ shopId: shop.id, enabled: true, threshold, bonusGold });

/** The customer's start as the web role sends it (raw: the INSERT grant names three columns, KI-78). */
async function start(
  c: Customer,
  shopId: string | null,
  eligible = true,
  extra = sql``,
): Promise<Started> {
  const [row] = await withScope(c.scope, (q) =>
    q.execute<Started>(sql`
      INSERT INTO game_sessions (user_id, shop_id, eligible${extra}) VALUES (${c.id}::uuid, ${shopId}::uuid, ${eligible})
      RETURNING id, membership_id AS "membershipId", seed, eligible, eligible_slot AS "eligibleSlot", threshold,
                bonus_gold AS "bonusGold", status, started_at AS "startedAt", uk_day::text AS "ukDay",
                week_start::text AS "weekStart"`),
  );
  if (!row) throw new Error("no session");
  return row;
}

/** The submit's one transition (the service in step D validates first; here only the database's walls). */
const scoreAs = (
  c: Customer,
  id: string,
  score: number,
  more: { reward?: boolean; status?: "scored" | "rejected" } = {},
) =>
  withScope(c.scope, (q) =>
    q.execute(sql`
      UPDATE game_sessions SET status = ${more.status ?? "scored"}, score = ${score}, game_ms = ${score * 400 + 400},
        drops = ARRAY[400]::float8[], perfects = 0, payload_hash = ${HASH},
        reject_reason = ${more.status === "rejected" ? "too_fast" : null},
        reward_status = ${more.reward ? "pending" : null}
      WHERE id = ${id}::uuid`),
  );

const sessionRow = async (id: string) => {
  const [row] = await db().select().from(gameSessions).where(eq(gameSessions.id, id));
  return row;
};

/** A session written as the table owner (tests only): the guard still sets the UK day and week. */
async function ownerSession(over: Partial<typeof gameSessions.$inferInsert> & { userId: string }) {
  const [row] = await db()
    .insert(gameSessions)
    .values({ ukDay: "2000-01-01", weekStart: "2000-01-01", ...over })
    .returning();
  if (!row) throw new Error("no session");
  return row;
}

async function scored(
  c: Customer & { membershipId?: string },
  shop: Shop | null,
  score: number,
  at = new Date(),
) {
  return ownerSession({
    userId: c.id,
    shopId: shop?.id ?? null,
    membershipId: shop ? (c.membershipId ?? null) : null,
    startedAt: at,
    status: "scored",
    submittedAt: at,
    score,
    gameMs: score * 400 + 400,
    drops: [400],
    perfects: 0,
    payloadHash: Buffer.alloc(32, 1),
  });
}

const optIn = (c: Customer, on = true) =>
  withScope(c.scope, (q) =>
    q.execute(sql`
      INSERT INTO game_profiles (user_id, board_opt_in) VALUES (${c.id}::uuid, ${on})
      ON CONFLICT (user_id) DO UPDATE SET board_opt_in = EXCLUDED.board_opt_in`),
  );

type BoardRow = { rank: number; display: string; score: number; mine: boolean };
const board = (c: Customer, shop: Shop, week = londonWeekStart(new Date())) =>
  withScope(c.scope, (q) =>
    q.execute<BoardRow>(sql`SELECT * FROM game_board(${shop.id}::uuid, ${week}::date)`),
  ).then((rows) => [...rows]);

// Rows dated "a minute ago" and the database's current UK day and week must agree (KI-349).
beforeAll(() => clearOfUkMidnight(), 180_000);

beforeEach(async () => {
  await setRewardsFlag(true);
  // The migration inserts the platform row; the integration setup truncates every table, so put it back.
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
});

afterEach(async () => {
  await db().update(gamePlatformSettings).set({
    eligiblePlaysPerDay: GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay,
    bonusMaxGold: GAME_PLATFORM_DEFAULTS.bonusMaxGold,
    thresholdMin: GAME_PLATFORM_DEFAULTS.thresholdMin,
    thresholdMax: GAME_PLATFORM_DEFAULTS.thresholdMax,
  });
});

describe("[P4-07] game settings rows", () => {
  it("[P4-07] the platform row exists with the defaults; its bounds are checked; one row only", async () => {
    const rows = await db().select().from(gamePlatformSettings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(GAME_PLATFORM_DEFAULTS);
    expect(await pgCode(() => db().insert(gamePlatformSettings).values({ id: false }))).toBe(
      "23514",
    );
    expect(
      await pgCode(() => db().update(gamePlatformSettings).set({ eligiblePlaysPerDay: 11 })),
    ).toBe("23514");
    expect(await pgCode(() => db().update(gamePlatformSettings).set({ thresholdMin: 300 }))).toBe(
      "23514",
    );
    expect(await pgCode(() => db().update(gamePlatformSettings).set({ bonusMaxGold: 101 }))).toBe(
      "23514",
    );
  });

  it("[P4-07] the platform row: every signed-in scope reads it; only an admin owner changes it (stamped)", async () => {
    const shop = await makeShop();
    const c = await customer();
    const team = await owner(shop);
    const boss = await admin("owner");
    const support = await admin("support");
    for (const scope of [c.scope, team, boss.scope]) {
      const rows = await withScope(scope, (q) => q.select().from(gamePlatformSettings));
      expect(rows).toHaveLength(1);
    }
    for (const scope of [c.scope, team, support.scope]) {
      const changed = await withScope(scope, (q) =>
        q.execute(sql`UPDATE game_platform_settings SET bonus_max_gold = 40 RETURNING id`),
      ).catch(() => []);
      expect([...changed]).toHaveLength(0);
    }
    await withScope(boss.scope, (q) =>
      q.execute(sql`UPDATE game_platform_settings SET bonus_max_gold = 40`),
    );
    const [row] = await db().select().from(gamePlatformSettings);
    expect(row).toMatchObject({ bonusMaxGold: 40, updatedBy: boss.id });
    // updated_by is the database's, not the client's.
    expect(
      await pgCode(() =>
        withScope(boss.scope, (q) =>
          q.execute(sql`UPDATE game_platform_settings SET updated_by = ${c.id}::uuid`),
        ),
      ),
    ).toBe("42501");
  });

  it("[P4-07] shop reward settings: off by default; the owner writes their own shop only; team, members and admins read", async () => {
    const [a, b] = await Promise.all([makeShop(), makeShop()]);
    const ownerA = await owner(a);
    const ownerB = await owner(b);
    const staffUser = await makeUser();
    await makeStaff(a.id, staffUser.id, "staff");
    const staffA = mintShopScope({ userId: staffUser.id, shopId: a.id, role: "staff" });
    const memberA = await member(a);
    const outsider = await customer();
    const save = (scope: typeof ownerA, shopId: string) =>
      withScope(scope, (q) =>
        q.execute(sql`
          INSERT INTO game_reward_settings (shop_id, enabled, threshold, bonus_gold)
          VALUES (${shopId}::uuid, true, 25, 12)
          ON CONFLICT (shop_id) DO UPDATE SET enabled = EXCLUDED.enabled, threshold = EXCLUDED.threshold,
            bonus_gold = EXCLUDED.bonus_gold`),
      );
    expect(await pgCode(() => save(ownerB, a.id))).toBe("42501");
    expect(await pgCode(() => save(staffA, a.id))).toBe("42501");
    await save(ownerA, a.id);
    const [row] = await db()
      .select()
      .from(gameRewardSettings)
      .where(eq(gameRewardSettings.shopId, a.id));
    expect(row).toMatchObject({ enabled: true, threshold: 25, bonusGold: 12 });
    expect(row?.updatedBy).not.toBeNull();
    // Static bounds in the database, whatever the form allows.
    expect(
      await pgCode(() =>
        withScope(ownerA, (q) =>
          q.execute(
            sql`UPDATE game_reward_settings SET bonus_gold = 101 WHERE shop_id = ${a.id}::uuid`,
          ),
        ),
      ),
    ).toBe("23514");
    const reads = async (scope: Scope) =>
      (await withScope(scope, (q) => q.select().from(gameRewardSettings))).map((r) => r.shopId);
    expect(await reads(staffA)).toEqual([a.id]);
    expect(await reads(memberA.scope)).toEqual([a.id]);
    expect(await reads(outsider.scope)).toEqual([]);
    expect(await reads(ownerB)).toEqual([]);
    expect(await reads((await admin("support")).scope)).toContain(a.id);
    // A new shop has no row: rewards off.
    expect(
      await db().select().from(gameRewardSettings).where(eq(gameRewardSettings.shopId, b.id)),
    ).toEqual([]);
    expect(
      (await db().insert(gameRewardSettings).values({ shopId: b.id }).returning())[0],
    ).toMatchObject({
      enabled: false,
    });
  });
});

describe("[P4-07] starting a session: the database decides (design check MUST 1, MUST 3)", () => {
  it("[P4-07] id, seed, start time, status and the UK day and week come from the database, whatever the client sent", async () => {
    const shop = await makeShop();
    const c = await member(shop);
    // Column grants: the web role names only user, shop and the eligibility request.
    for (const col of [
      "id",
      "seed",
      "started_at",
      "status",
      "membership_id",
      "threshold",
      "eligible_slot",
    ]) {
      expect(
        await pgCode(() =>
          withScope(c.scope, (q) =>
            q.execute(
              sql`INSERT INTO game_sessions (user_id, ${sql.raw(col)}) VALUES (${c.id}::uuid, NULL)`,
            ),
          ),
        ),
        col,
      ).toBe("42501");
    }
    const s = await start(c, null, false);
    expect(s).toMatchObject({
      status: "open",
      eligible: false,
      membershipId: null,
      threshold: null,
    });
    expect(Number.isInteger(s.seed)).toBe(true);
    const startedAt = new Date(s.startedAt);
    expect(Math.abs(startedAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(s.weekStart).toBe(londonWeekStart(startedAt));
    expect(s.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    const seeds = new Set<number>();
    for (let i = 0; i < 4; i += 1) seeds.add((await start(c, null, false)).seed);
    expect(seeds.size).toBeGreaterThan(1);
  });

  it("[P4-07] the UK day and week follow London time, DST included (Sunday 23:59 starts count for the week before)", async () => {
    const c = await customer();
    const cases: [string, string, string][] = [
      ["2026-03-29T22:59:00Z", "2026-03-29", "2026-03-23"], // Sun 23:59 BST
      ["2026-03-29T23:00:00Z", "2026-03-30", "2026-03-30"], // Mon 00:00 BST
      ["2026-10-25T23:59:59Z", "2026-10-25", "2026-10-19"], // Sun 23:59:59 GMT
      ["2026-10-26T00:00:00Z", "2026-10-26", "2026-10-26"], // Mon 00:00 GMT
    ];
    for (const [at, day, week] of cases) {
      const s = await ownerSession({ userId: c.id, startedAt: new Date(at), status: "superseded" });
      expect([s.ukDay, s.weekStart], at).toEqual([day, week]);
      expect(s.weekStart).toBe(londonWeekStart(new Date(at)));
    }
  });

  it("[P4-07] another user's id, a team or admin scope, a non-member's shop, a member who left, a blocked or erased account: refused", async () => {
    const shop = await makeShop();
    const c = await member(shop);
    const other = await customer();
    expect(
      await pgCode(() =>
        withScope(c.scope, (q) =>
          q.execute(
            sql`INSERT INTO game_sessions (user_id, shop_id) VALUES (${other.id}::uuid, NULL)`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(await pgCode(() => start(other, shop.id))).toBe("42501");
    const team = await owner(shop);
    expect(
      await pgCode(() =>
        withScope(team, (q) =>
          q.execute(sql`INSERT INTO game_sessions (user_id, shop_id) VALUES (${c.id}::uuid, NULL)`),
        ),
      ),
    ).toBe("42501");
    const leaver = await member(shop);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, leaver.membershipId));
    expect(await pgCode(() => start(leaver, shop.id))).toBe("42501");
    expect((await start(leaver, null)).eligible).toBe(false);
    const blocked = await member(shop);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    expect(await pgCode(() => start(blocked, shop.id))).toBe("42501");
    expect(await pgCode(() => start(blocked, null))).toBe("42501");
    const erased = await member(shop);
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, erased.id));
    expect(await pgCode(() => start(erased, null))).toBe("42501");
  });

  it("[P4-07] a rewarded play: the caller's membership and the shop's threshold and bonus clamped to the platform row", async () => {
    const shop = await makeShop();
    await rewardsOn(shop, 500, 90);
    const c = await member(shop);
    const s = await start(c, shop.id);
    expect(s).toMatchObject({
      membershipId: c.membershipId,
      eligible: true,
      eligibleSlot: 1,
      threshold: GAME_PLATFORM_DEFAULTS.thresholdMax,
      bonusGold: GAME_PLATFORM_DEFAULTS.bonusMaxGold,
    });
    await db()
      .update(gameRewardSettings)
      .set({ threshold: 2 })
      .where(eq(gameRewardSettings.shopId, shop.id));
    expect((await start(c, shop.id)).threshold).toBe(GAME_PLATFORM_DEFAULTS.thresholdMin);
    // A practice session asked for nothing; a session for the shop that didn't ask isn't rewarded.
    expect((await start(c, null, true)).eligible).toBe(false);
    expect((await start(c, shop.id, false)).eligible).toBe(false);
  });

  it("[P4-07] not rewarded: the kill switch off, the shop's switch off or no settings, or (MUST 3) the caller is on the shop's team", async () => {
    const [on, off, none] = await Promise.all([makeShop(), makeShop(), makeShop()]);
    await rewardsOn(on);
    await db().insert(gameRewardSettings).values({ shopId: off.id, enabled: false });
    const c = await customer();
    for (const shop of [on, off, none]) await makeMembership(c.id, shop.id);
    expect((await start(c, off.id)).eligible).toBe(false);
    expect((await start(c, none.id)).eligible).toBe(false);
    await setRewardsFlag(false);
    expect((await start(c, on.id)).eligible).toBe(false);
    await setRewardsFlag(true);
    expect((await start(c, on.id)).eligible).toBe(true);
    // Staff (any role, active or not) never earn at their own shop; elsewhere they may.
    const staff = await member(on);
    await makeStaff(on.id, staff.id, "staff", { active: false });
    const s = await start(staff, on.id);
    expect(s).toMatchObject({
      eligible: false,
      eligibleSlot: null,
      threshold: null,
      membershipId: staff.membershipId,
    });
  });

  it("[P4-07] ten rewarded plays a UK day across shops; the eleventh is practice; the 10th and 11th in parallel: one rewarded", async () => {
    const [a, b] = await Promise.all([makeShop(), makeShop()]);
    await Promise.all([rewardsOn(a), rewardsOn(b)]);
    const c = await customer();
    await makeMembership(c.id, a.id);
    await makeMembership(c.id, b.id);
    const slots: (number | null)[] = [];
    for (let i = 0; i < 9; i += 1) slots.push((await start(c, i % 2 ? a.id : b.id)).eligibleSlot);
    expect(slots).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const both = await Promise.all([start(c, a.id), start(c, b.id)]);
    expect(both.map((s) => s.eligible).sort()).toEqual([false, true]);
    expect(both.map((s) => s.eligibleSlot)).toContain(10);
    expect((await start(c, a.id)).eligible).toBe(false);
    // Only the newest start is open: each start superseded the one before.
    const open = await db()
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(sql`${gameSessions.userId} = ${c.id} AND ${gameSessions.status} = 'open'`);
    expect(open).toHaveLength(1);
  });

  it("[P4-07] the platform's daily number applies; today's bonus already earned at a shop → not rewarded, no slot spent", async () => {
    const [a, b] = await Promise.all([makeShop(), makeShop()]);
    await Promise.all([rewardsOn(a, 5), rewardsOn(b, 5)]);
    const c = await customer();
    await makeMembership(c.id, a.id);
    await makeMembership(c.id, b.id);
    const first = await start(c, a.id);
    await scoreAs(c, first.id, 6, { reward: true });
    const again = await start(c, a.id);
    expect(again).toMatchObject({ eligible: false, eligibleSlot: null });
    expect((await start(c, b.id)).eligibleSlot).toBe(2);
    await db().update(gamePlatformSettings).set({ eligiblePlaysPerDay: 2 });
    expect((await start(c, b.id)).eligible).toBe(false);
  });

  it("[P4-07] supersede: only the database moves a session to superseded (no client GUC), and only the caller's own", async () => {
    const c = await customer();
    const other = await customer();
    const mine = await start(c, null);
    const theirs = await start(other, null);
    expect(
      await pgCode(() =>
        withScope(c.scope, (q) =>
          q.execute(
            sql`UPDATE game_sessions SET status = 'superseded' WHERE id = ${mine.id}::uuid`,
          ),
        ),
      ),
    ).toBe("42501");
    // The definer called directly touches only the caller's own open session.
    await withScope(c.scope, (q) => q.execute(sql`SELECT * FROM game_session_begin(NULL, false)`));
    expect((await sessionRow(mine.id))?.status).toBe("superseded");
    expect((await sessionRow(theirs.id))?.status).toBe("open");
    const team = await owner(await makeShop());
    expect(
      await pgCode(() =>
        withScope(team, (q) => q.execute(sql`SELECT * FROM game_session_begin(NULL, false)`)),
      ),
    ).toBe("42501");
  });
});

describe("[P4-07] the one scoring transition (column grants MUST 2 + guard)", () => {
  it("[P4-07] the web role may update only the result columns; reward ledger and refusal are the worker's", async () => {
    const cols = await db().execute<{ col: string }>(sql`
      SELECT table_name || '.' || column_name AS col FROM information_schema.column_privileges
      WHERE grantee = 'moz_app' AND privilege_type = 'UPDATE' AND table_schema = 'public'
        AND table_name IN ('game_sessions', 'game_profiles') ORDER BY 1`);
    expect([...cols].map((r) => r.col)).toEqual([
      "game_profiles.board_opt_in",
      "game_sessions.drops",
      "game_sessions.game_ms",
      "game_sessions.payload_hash",
      "game_sessions.perfects",
      "game_sessions.reject_reason",
      "game_sessions.reward_status",
      "game_sessions.score",
      "game_sessions.status",
      "game_sessions.submitted_at",
    ]);
    const c = await customer();
    const s = await start(c, null);
    for (const set of [
      sql`reward_ledger_id = ${newId()}::uuid`,
      sql`reward_refused_reason = 'x'`,
      sql`seed = 1`,
      sql`eligible = true`,
      sql`started_at = now() - interval '1 day'`,
      sql`user_id = ${c.id}::uuid`,
    ]) {
      expect(
        await pgCode(() =>
          withScope(c.scope, (q) =>
            q.execute(sql`UPDATE game_sessions SET ${set} WHERE id = ${s.id}::uuid`),
          ),
        ),
      ).toBe("42501");
    }
  });

  it("[P4-07] open → scored or rejected once, stamped now; never again; never after 30 minutes", async () => {
    const c = await customer();
    const s = await start(c, null);
    await scoreAs(c, s.id, 7);
    const row = await sessionRow(s.id);
    expect(row).toMatchObject({ status: "scored", score: 7 });
    expect(Math.abs((row?.submittedAt?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(await pgCode(() => scoreAs(c, s.id, 9))).toBe("42501");
    expect(await pgCode(() => scoreAs(c, s.id, 7, { status: "rejected" }))).toBe("42501");
    const r = await start(c, null);
    await scoreAs(c, r.id, 3, { status: "rejected" });
    expect(await sessionRow(r.id)).toMatchObject({ status: "rejected", rejectReason: "too_fast" });
    expect(await pgCode(() => scoreAs(c, r.id, 3))).toBe("42501");
    // Back to open, or to superseded, by the web role: refused.
    const o = await start(c, null);
    expect(
      await pgCode(() =>
        withScope(c.scope, (q) =>
          q.execute(sql`UPDATE game_sessions SET status = 'open' WHERE id = ${o.id}::uuid`),
        ),
      ),
    ).toBe("42501");
    // 31 minutes old: can't be scored (a rejection still can).
    await db().update(gameSessions).set({ status: "superseded" }).where(eq(gameSessions.id, o.id));
    const old = await ownerSession({
      userId: c.id,
      startedAt: new Date(Date.now() - 31 * 60_000),
    });
    expect(await pgCode(() => scoreAs(c, old.id, 4))).toBe("42501");
    await scoreAs(c, old.id, 4, { status: "rejected" });
    expect((await sessionRow(old.id))?.status).toBe("rejected");
  });

  it("[P4-07] reward pending only for a scored rewarded play at or over its threshold; one per shop per customer per UK day", async () => {
    const shop = await makeShop();
    await rewardsOn(shop, 10, 5);
    const c = await member(shop);
    const practice = await start(c, null);
    expect(await pgCode(() => scoreAs(c, practice.id, 50, { reward: true }))).toBe("23514");
    const low = await start(c, shop.id);
    expect(await pgCode(() => scoreAs(c, low.id, 9, { reward: true }))).toBe("23514");
    await scoreAs(c, low.id, 9);
    const hit = await start(c, shop.id);
    await scoreAs(c, hit.id, 10, { reward: true });
    expect((await sessionRow(hit.id))?.rewardStatus).toBe("pending");
    expect(
      await pgCode(() =>
        withScope(c.scope, (q) =>
          q.execute(
            sql`UPDATE game_sessions SET reward_status = 'paid' WHERE id = ${hit.id}::uuid`,
          ),
        ),
      ),
    ).toBe("42501");
    // Two rewarded sessions racing for the same day's bonus at the shop: the unique index keeps one.
    const twin = await ownerSession({
      userId: c.id,
      shopId: shop.id,
      membershipId: c.membershipId,
      eligible: true,
      eligibleSlot: 9,
      threshold: 10,
      bonusGold: 5,
    });
    expect(await pgCode(() => scoreAs(c, twin.id, 12, { reward: true }))).toBe("23505");
    // The worker (moz_worker) settles it.
    await dbAs("system").execute(
      sql`UPDATE game_sessions SET reward_status = 'paid', reward_ledger_id = ${newId()}::uuid WHERE id = ${hit.id}::uuid`,
    );
    expect((await sessionRow(hit.id))?.rewardStatus).toBe("paid");
  });

  it("[P4-07] RLS: a customer sees and changes only their own sessions; the team sees none; an admin reads", async () => {
    const shop = await makeShop();
    const c = await member(shop);
    const other = await member(shop);
    const s = await start(c, shop.id);
    const theirs = await start(other, shop.id);
    const seen = await withScope(c.scope, (q) =>
      q.select({ id: gameSessions.id }).from(gameSessions),
    );
    expect(seen.map((r) => r.id)).toEqual([s.id]);
    const changed = await withScope(c.scope, (q) =>
      q.execute(
        sql`UPDATE game_sessions SET status = 'rejected', reject_reason = 'replay' WHERE id = ${theirs.id}::uuid RETURNING id`,
      ),
    );
    expect([...changed]).toEqual([]);
    expect((await sessionRow(theirs.id))?.status).toBe("open");
    const team = await owner(shop);
    expect(await withScope(team, (q) => q.select().from(gameSessions))).toEqual([]);
    const a = await admin("support");
    const all = await withScope(a.scope, (q) =>
      q.select({ id: gameSessions.id }).from(gameSessions),
    );
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([s.id, theirs.id]));
  });
});

describe("[P4-07] game profiles", () => {
  it("[P4-07] the customer's own row: opt-in off by default, the handle and best set by the database; the consent time stamped", async () => {
    const c = await customer();
    const other = await customer();
    for (const col of ["handle", "best_score", "opted_in_at"]) {
      expect(
        await pgCode(() =>
          withScope(c.scope, (q) =>
            q.execute(
              sql`INSERT INTO game_profiles (user_id, ${sql.raw(col)}) VALUES (${c.id}::uuid, NULL)`,
            ),
          ),
        ),
        col,
      ).toBe("42501");
    }
    await optIn(c, false);
    const [p] = await db().select().from(gameProfiles).where(eq(gameProfiles.userId, c.id));
    expect(p).toMatchObject({ boardOptIn: false, optedInAt: null, bestScore: 0 });
    expect(p?.handle).toBeGreaterThanOrEqual(1000);
    expect(p?.handle).toBeLessThanOrEqual(9999);
    await optIn(c, true);
    const [on] = await db().select().from(gameProfiles).where(eq(gameProfiles.userId, c.id));
    expect(on?.optedInAt).not.toBeNull();
    expect(on?.handle).toBe(p?.handle);
    await optIn(c, false);
    expect(
      (await db().select().from(gameProfiles).where(eq(gameProfiles.userId, c.id)))[0]?.optedInAt,
    ).toBeNull();
    for (const set of [sql`best_score = 999`, sql`handle = 1234`, sql`opted_in_at = now()`]) {
      expect(
        await pgCode(() =>
          withScope(c.scope, (q) =>
            q.execute(sql`UPDATE game_profiles SET ${set} WHERE user_id = ${c.id}::uuid`),
          ),
        ),
      ).toBe("42501");
    }
    expect(
      await pgCode(() =>
        optIn(other, true).then(() =>
          withScope(c.scope, (q) =>
            q.execute(
              sql`INSERT INTO game_profiles (user_id, board_opt_in) VALUES (${other.id}::uuid, true)`,
            ),
          ),
        ),
      ),
    ).toBe("42501");
    expect(
      (await withScope(c.scope, (q) => q.select().from(gameProfiles))).map((r) => r.userId),
    ).toEqual([c.id]);
    // The handle never changes, for anyone.
    expect(
      await pgCode(() =>
        db().update(gameProfiles).set({ handle: 4321 }).where(eq(gameProfiles.userId, c.id)),
      ),
    ).toBe("42501");
  });

  it("[P4-07] the best score rises beside a scored session (never falls, never from a rejected one)", async () => {
    const c = await customer();
    const play = async (score: number, status: "scored" | "rejected" = "scored") => {
      const s = await start(c, null);
      await scoreAs(c, s.id, score, { status });
    };
    await play(12);
    const best = async () =>
      (await db().select().from(gameProfiles).where(eq(gameProfiles.userId, c.id)))[0]?.bestScore;
    expect(await best()).toBe(12);
    await play(5);
    expect(await best()).toBe(12);
    await play(40, "rejected");
    expect(await best()).toBe(12);
    await play(30);
    expect(await best()).toBe(30);
    expect(
      await pgCode(() =>
        db().update(gameProfiles).set({ bestScore: 3 }).where(eq(gameProfiles.userId, c.id)),
      ),
    ).toBe("42501");
  });
});

describe("[P4-07] the weekly board (game_board definer)", () => {
  it("[P4-07] members only: opted-in players, ranked 1, 2, 2, 4 by score then who got there first; score 0 never; names safe", async () => {
    const shop = await makeShop();
    const t0 = Date.now() - todayAgo(60_000);
    const sam = await member(shop, { fullName: "Sam Taylor", isAdultConfirmed: true });
    const ana = await member(shop, { fullName: "Ana", isAdultConfirmed: true });
    const kid = await member(shop, { fullName: "Kit Young", isAdultConfirmed: false });
    const bo = await member(shop, { fullName: "Bo Diddley", isAdultConfirmed: true }); // two letters are enough
    const zero = await member(shop);
    const shy = await member(shop);
    await scored(sam, shop, 30, new Date(t0));
    await scored(sam, shop, 12, new Date(t0 + 1000));
    await scored(ana, shop, 20, new Date(t0 + 2000));
    await scored(kid, shop, 20, new Date(t0 + 3000));
    await scored(bo, shop, 5, new Date(t0 + 4000));
    await scored(zero, shop, 0, new Date(t0 + 5000));
    await scored(shy, shop, 99, new Date(t0 + 6000));
    for (const p of [sam, ana, kid, bo, zero]) await optIn(p);
    const [kidProfile] = await db()
      .select()
      .from(gameProfiles)
      .where(eq(gameProfiles.userId, kid.id));
    const rows = await board(ana, shop);
    expect(rows).toEqual([
      { rank: 1, display: "Sam T.", score: 30, mine: false },
      { rank: 2, display: "Ana", score: 20, mine: true },
      { rank: 2, display: `Stacker ${String(kidProfile?.handle)}`, score: 20, mine: false },
      { rank: 4, display: "Bo D.", score: 5, mine: false },
    ]);
    // Never ids or full names: the definer returns these four columns only.
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["display", "mine", "rank", "score"]);
    // Another week is empty; a non-member, the team and a member who left are refused.
    expect(await board(ana, shop, "2020-01-06")).toEqual([]);
    const outsider = await customer();
    expect(await pgCode(() => board(outsider, shop))).toBe("42501");
    const team = await owner(shop);
    expect(
      await pgCode(() =>
        withScope(team, (q) =>
          q.execute(sql`SELECT * FROM game_board(${shop.id}::uuid, CURRENT_DATE)`),
        ),
      ),
    ).toBe("42501");
  });

  it("[P4-07] a member who left, a blocked account, an erased one, an opt-out and practice games drop off at once", async () => {
    const shop = await makeShop();
    const me = await member(shop, { fullName: "Me Myself", isAdultConfirmed: true });
    const leaver = await member(shop, { fullName: "Lee Left", isAdultConfirmed: true });
    const blocked = await member(shop, { fullName: "Bea Blocked", isAdultConfirmed: true });
    const erased = await member(shop, { fullName: "Eve Erased", isAdultConfirmed: true });
    const off = await member(shop, { fullName: "Otto Off", isAdultConfirmed: true });
    for (const p of [me, leaver, blocked, erased, off]) {
      await scored(p, shop, 10);
      await optIn(p);
    }
    await scored(me, null, 500);
    expect((await board(me, shop)).map((r) => r.display).sort()).toEqual([
      "Bea B.",
      "Eve E.",
      "Lee L.",
      "Me M.",
      "Otto O.",
    ]);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, leaver.membershipId));
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));
    await optIn(off, false);
    expect(await board(me, shop)).toEqual([{ rank: 1, display: "Me M.", score: 10, mine: true }]);
  });

  it("[P4-07] top 50 plus the caller's own row", async () => {
    const shop = await makeShop();
    const players = [];
    for (let i = 0; i < 51; i += 1)
      players.push(await member(shop, { fullName: `Player Number`, isAdultConfirmed: true }));
    for (const [i, p] of players.entries()) {
      await scored(p, shop, 100 - i);
      await optIn(p);
    }
    const last = players[50];
    if (!last) throw new Error("no player");
    const rows = await board(last, shop);
    expect(rows).toHaveLength(51);
    expect(rows.at(-1)).toMatchObject({ rank: 51, score: 50, mine: true });
    const first = players[0];
    if (!first) throw new Error("no player");
    expect(await board(first, shop)).toHaveLength(50);
  });

  it("[P4-07] the SQL name rule matches board.ts case for case", async () => {
    const cases: [string | null, boolean][] = [
      ["Sam Taylor", true],
      ["Sam Taylor", false],
      ["Sam", true],
      ["  sam   taylor  ", true],
      ["Sam van der Berg", true],
      ["S Taylor", true],
      ["sam@example.com", true],
      ["Sam 2", true],
      ["Sam \u0663", true],
      ["\uff33\uff41\uff4d \uff11", true],
      ["\u202eSam Taylor", true],
      ["Sam\u200b Taylor", true],
      ["Sa\u200bm", true],
      ["\u200b\u200b", true],
      ["Sam\tTaylor\nJones", true],
      ["Zoë émile", true],
      ["Ólafur Örn", true],
      ["Li \u00a0 Wei", true],
      ["\ufeffAnn\ufeff Lee", true],
      ["\u0085Ann", true],
      ["É", true],
      ["Ann \u{1F600}", true],
      ["\u{E0041}Ann Lee", true],
      ["", true],
      [null, true],
    ];
    for (const [fullName, adult] of cases) {
      const [row] = await db().execute<{ name: string }>(
        sql`SELECT game_board_name(${fullName}, ${adult}, 4821::smallint) AS name`,
      );
      expect(row?.name, JSON.stringify(fullName)).toBe(
        boardName({ fullName, isAdultConfirmed: adult, handle: 4821 }),
      );
    }
  });
});

describe("[P4-07] erasure, retention and the seed", () => {
  it("[P4-07] the DSAR export: the player's board choice, handle and best, and each game (a rejection's reason never shown)", async () => {
    const shop = await makeShop({ name: "Kettle Corner", tradingName: null });
    const c = await member(shop);
    const other = await member(shop);
    await optIn(c);
    const s = await start(c, shop.id);
    await scoreAs(c, s.id, 14);
    const r = await start(c, null);
    await scoreAs(c, r.id, 9, { status: "rejected" });
    await scored(other, shop, 33);
    const data = await readDsarData(SYSTEM, c.id, () => "");
    const [profile] = data["game"] ?? [];
    expect(profile).toMatchObject({ shown_on_leaderboards: true, best_score: 14 });
    expect(String(profile?.["handle"])).toMatch(/^Stacker \d{4}$/);
    expect(data["game_sessions"]).toEqual([
      expect.objectContaining({ shop: "Kettle Corner", status: "scored", score: 14, bonus: null }),
      expect.objectContaining({ shop: null, status: "rejected", score: null, bonus: null }),
    ]);
    const text = JSON.stringify(data);
    expect(text).not.toContain("too_fast");
    expect(text).not.toContain(other.id);
  });

  it("[P4-07] erasure deletes the customer's game profile and sessions (off every board)", async () => {
    const shop = await makeShop();
    const gone = await member(shop, { fullName: "Gail Gone", isAdultConfirmed: true });
    const stays = await member(shop);
    await scored(gone, shop, 9);
    await scored(stays, shop, 3);
    await optIn(gone);
    const boss = await admin("owner");
    const opened = await openCustomerDataRequest(boss.scope, {
      userId: gone.id,
      kind: "deletion",
      ip: "203.0.113.9",
    });
    await runCustomerEraseJob({ requestId: opened.request.id }, boss.scope);
    expect(await db().select().from(gameSessions).where(eq(gameSessions.userId, gone.id))).toEqual(
      [],
    );
    expect(await db().select().from(gameProfiles).where(eq(gameProfiles.userId, gone.id))).toEqual(
      [],
    );
    expect(
      await db().select().from(gameSessions).where(eq(gameSessions.userId, stays.id)),
    ).toHaveLength(1);
  });

  it("[P4-07] retention: sessions go 12 months after their start, not before; an open fraud flag keeps its session", async () => {
    const c = await customer();
    const old = await ownerSession({
      userId: c.id,
      startedAt: new Date(Date.now() - 13 * MONTH),
      status: "superseded",
    });
    const held = await ownerSession({
      userId: c.id,
      startedAt: new Date(Date.now() - 13 * MONTH),
      status: "superseded",
    });
    const heldByEntity = await ownerSession({
      userId: c.id,
      startedAt: new Date(Date.now() - 13 * MONTH),
      status: "superseded",
    });
    const young = await ownerSession({
      userId: c.id,
      startedAt: new Date(Date.now() - 11 * MONTH),
      status: "superseded",
    });
    await db()
      .insert(fraudFlags)
      .values([
        {
          rule: "game_score_implausible",
          entity: "game_player_day",
          entityId: newId(),
          details: { sessionId: held.id },
        },
        { rule: "game_score_implausible", entity: "game_session", entityId: heldByEntity.id },
      ]);
    await expect(
      dbAs("system").execute(sql`DELETE FROM game_sessions WHERE id = ${young.id}::uuid`),
    ).rejects.toThrow();
    await expect(
      dbAs("system").execute(sql`DELETE FROM game_sessions WHERE id = ${held.id}::uuid`),
    ).rejects.toThrow();
    const result = await runRetention(SYSTEM);
    expect(result.gameSessions).toBeGreaterThanOrEqual(1);
    const left = (
      await db()
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(eq(gameSessions.userId, c.id))
    ).map((r) => r.id);
    expect(left.sort()).toEqual([held.id, heldByEntity.id, young.id].sort());
    expect(left).not.toContain(old.id);
    // Once the flag is closed the evidence follows the schedule.
    await db()
      .update(fraudFlags)
      .set({ status: "dismissed" })
      .where(eq(fraudFlags.entityId, heldByEntity.id));
    await runRetention(SYSTEM);
    expect(await sessionRow(heldByEntity.id)).toBeUndefined();
  });

  it("[P4-07] retention: an open player-day flag holds every refused session of that player and day, not only the first", async () => {
    const c = await customer();
    const stranger = await customer();
    const long = new Date(Date.now() - 13 * MONTH);
    long.setUTCHours(12, 0, 0, 0); // midday, so a minute later is the same UK day
    const refused = (userId: string, startedAt: Date) =>
      ownerSession({
        userId,
        startedAt,
        status: "rejected",
        submittedAt: startedAt,
        rejectReason: "too_fast",
      });
    const first = await refused(c.id, long);
    const second = await refused(c.id, new Date(long.getTime() + 60_000));
    const otherDay = await refused(c.id, new Date(long.getTime() - 2 * 86_400_000));
    const theirs = await refused(stranger.id, long);
    const day = first.ukDay;
    expect(second.ukDay).toBe(day);
    // The real flag job: one flag per player and UK day, so only the first refusal's session is named in it.
    for (const s of [first, second]) {
      await flagGameScoreJob(
        { sessionId: s.id, ukDay: day, reason: "too_fast", score: 5, gameMs: 100, drops: 6 },
        c.scope,
      );
    }
    const flags = await db()
      .select()
      .from(fraudFlags)
      .where(eq(fraudFlags.entityId, playerDayId(c.id, day)));
    expect(flags).toHaveLength(1);
    expect(flags[0]?.details).toMatchObject({ sessionId: first.id });
    await expect(
      dbAs("system").execute(sql`DELETE FROM game_sessions WHERE id = ${second.id}::uuid`),
    ).rejects.toThrow();
    await runRetention(SYSTEM);
    expect(await sessionRow(first.id)).toBeDefined();
    expect(await sessionRow(second.id)).toBeDefined();
    expect(await sessionRow(otherDay.id)).toBeUndefined();
    expect(await sessionRow(theirs.id)).toBeUndefined();
    // Closed: both follow the 12-month schedule.
    await db()
      .update(fraudFlags)
      .set({ status: "dismissed" })
      .where(eq(fraudFlags.id, flags[0]!.id));
    await runRetention(SYSTEM);
    expect(await sessionRow(first.id)).toBeUndefined();
    expect(await sessionRow(second.id)).toBeUndefined();
  });

  it("[P4-07] the seed switches the game_rewards kill switch on (shops stay off)", async () => {
    await db().delete(featureFlags).where(eq(featureFlags.key, "game_rewards"));
    await runSeed(db());
    const [flag] = await db()
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, "game_rewards"));
    expect(flag?.enabled).toBe(true);
  });
});
