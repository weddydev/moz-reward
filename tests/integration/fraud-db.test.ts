import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { parseFlagEvidence } from "@/lib/fraud/details";
import { DEVICE_BROWSER_FAMILIES } from "@/lib/fraud/device";
import { playerDayId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { flagSeverity } from "@/lib/fraud/severity";
import { newId } from "@/lib/id";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  deviceSignals,
  fraudAwardEvents,
  fraudCursors,
  fraudCustomerDays,
  fraudFlags,
  fraudShopAwardDays,
  fraudStaffCustomerWeeks,
  gameProfiles,
  gameSessions,
} from "@/server/db/schema";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { transaction, withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { recordFraudFlag } from "@/server/repos/fraud";
import { purgeBatch } from "@/server/repos/retention";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * P4-08 step C: the fraud monitor's database walls (migration 0127; plan docs/plans/p4-08.md §3, design check 11 Dec
 * M8, S2, S3, S7, S8): severity (SQL twin of `flagSeverity`) and parties filled on insert and backfilled once, the
 * narrowed flag reads, the per-role resolve guard, the worker-only aggregates and cursor, device signals through
 * their definers only, the void definer, retention, erasure, the DSAR export and the overview's fraud section.
 */

const SYSTEM = systemScope("fraud db tests");
const DAY = 86_400_000;
const hash = (byte: number, len = 32) => Buffer.alloc(len, byte);

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function admin(role: "owner" | "support" | "moderator" | "finance") {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return { id: u.id, scope: mintAdminScope({ userId: u.id, role }) };
}
type Admin = Awaited<ReturnType<typeof admin>>;

/** A shop with an owner and a staff member, and a customer's approved visit approved by the owner. */
async function awardWorld() {
  const shop = await makeShop();
  const owner = await makeUser();
  const staffer = await makeUser();
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  const customer = await makeUser();
  await makeCustomerProfile(customer.id);
  const member = await makeMembership(customer.id, shop.id);
  const visit = await approvedVisit(member, { amountPence: 450 });
  return { shop, owner, staffer, customer, member, visit };
}

/** A flag as the worker records it (only the fields the jobs pass today; the trigger fills the rest). */
async function raise(
  rule: string,
  entity: string,
  entityId: string,
  details: Record<string, string | number>,
) {
  await transaction(SYSTEM, (tx) =>
    recordFraudFlag(SYSTEM, { rule, entity: entity as "receipt", entityId, details }, tx),
  );
  const [row] = await db().select().from(fraudFlags).where(eq(fraudFlags.entityId, entityId));
  if (!row) throw new Error("no flag");
  return row;
}

async function openFlag(over: Partial<typeof fraudFlags.$inferInsert> = {}) {
  const [row] = await db()
    .insert(fraudFlags)
    .values({ rule: "award_to_team_member", entity: "receipt", entityId: newId(), ...over })
    .returning();
  if (!row) throw new Error("no flag");
  return row;
}

const flagRow = async (id: string) =>
  (await db().select().from(fraudFlags).where(eq(fraudFlags.id, id)))[0];

/** An admin's resolve, as the web role sends it (the four granted columns). */
const resolveAs = (a: Admin, id: string, set: Partial<typeof fraudFlags.$inferInsert>) =>
  withScope(a.scope, (q) =>
    q
      .update(fraudFlags)
      .set({ resolvedBy: a.id, ...set })
      .where(eq(fraudFlags.id, id))
      .returning({ id: fraudFlags.id }),
  );

const asWorker = (id: string, set: Partial<typeof fraudFlags.$inferInsert>) =>
  withScope(SYSTEM, (q) =>
    q.update(fraudFlags).set(set).where(eq(fraudFlags.id, id)).returning({ id: fraudFlags.id }),
  );

describe("[P4-08] fraud_flags: severity twin, parties and the backfill", () => {
  const u = newId();
  const shopId = newId();
  const day = "2026-10-25";
  /** Every rule at both sides of its severity bound (flagSeverity's unit tests hold the TS side). */
  const CASES: { rule: string; details: Record<string, string | number> }[] = [
    {
      rule: "award_over_shop_average",
      details: { shopId, requestId: u, gold: 300, windowAwards: 20, windowGold: 600 },
    },
    {
      rule: "award_over_shop_average",
      details: { shopId, requestId: u, gold: 301, windowAwards: 20, windowGold: 600 },
    },
    {
      rule: "award_over_shop_average",
      details: { shopId, requestId: u, gold: 9_999, windowAwards: 19, windowGold: 19 },
    },
    {
      rule: "customer_daily_awards",
      details: { userId: u, shopId, requestId: u, ukDay: day, awards: 11 },
    },
    ...[10, 11].map((awards) => ({
      rule: "staff_customer_weekly",
      details: {
        staffUserId: u,
        userId: u,
        shopId,
        requestId: u,
        weekStart: day,
        awards,
        party: "approver",
      },
    })),
    ...[{ outsideShop: 0 }, { outsideShop: 1 }, {}].map((extra) => ({
      rule: "award_same_device",
      details: {
        shopId,
        requestId: u,
        membershipId: u,
        signal: "browser+ip",
        party: "approver",
        matches: 1,
        ...extra,
      },
    })),
    {
      rule: "award_to_team_member",
      details: { shopId, requestId: u, membershipId: u, teamRole: "staff" },
    },
    ...[7, 8].map((accounts) => ({
      rule: "device_many_accounts",
      details: { keyKind: "browser", accounts, ukMonth: "2026-10" },
    })),
    { rule: "device_signal_cap", details: { userId: u, ukDay: day, rows: 50 } },
    ...(
      [
        ["replay", 100],
        ["unknown_session", 5],
        ["seed_mismatch", 5],
        ["too_fast", 19],
        ["too_fast", 20],
        ["burst", 5],
        ["malformed", 5],
      ] as const
    ).map(([reason, score]) => ({
      rule: "game_score_implausible",
      details: { userId: u, ukDay: day, reason, score, gameMs: 1_000, drops: 3 },
    })),
    {
      rule: "game_score_pattern",
      details: { userId: u, ukDay: day, sessionId: u, perfects: 25, drops: 25, score: 25 },
    },
    { rule: "referral_unknown_code", details: { shopId, membershipId: u } },
    { rule: "referral_other_shop", details: { shopId, membershipId: u } },
    { rule: "referral_self", details: { shopId, membershipId: u } },
    {
      rule: "referral_same_device",
      details: { shopId, referralId: u, signal: "ip+ua", matches: 1 },
    },
    { rule: "referral_award_reversed", details: { shopId, referralId: u, receiptId: u } },
    { rule: "referral_velocity", details: { userId: u, shopId, ukDay: day, qualified: 4 } },
    ...[3.1, 50, 50.1].map((distanceKm) => ({
      rule: "request_far_from_shop",
      details: { shopId, requestId: u, distanceKm },
    })),
  ];

  it("the SQL twin grades every rule exactly as flagSeverity, at each bound", async () => {
    expect(new Set(CASES.map((c) => c.rule))).toEqual(new Set(Object.values(FRAUD_RULES)));
    for (const c of CASES) {
      const [row] = await db().execute<{ s: string }>(
        sql`SELECT public.fraud_flag_severity(${c.rule}, ${JSON.stringify(c.details)}::jsonb)::text AS s`,
      );
      expect({ ...c, s: row?.s }).toEqual({
        ...c,
        s: flagSeverity(parseFlagEvidence(c.rule, c.details)),
      });
    }
  });

  it("the device-signal family list is the TS list (definer and DEVICE_BROWSER_FAMILIES agree)", async () => {
    const [row] = await db().execute<{ src: string }>(
      sql`SELECT prosrc AS src FROM pg_proc WHERE proname = 'device_signal_upsert'`,
    );
    const list = /p_browser NOT IN \(([^)]*)\)/.exec(row?.src ?? "")?.[1] ?? "";
    expect(list.split(",").map((s) => s.trim().replace(/^'|'$/g, ""))).toEqual([
      ...DEVICE_BROWSER_FAMILIES,
    ]);
  });

  it("a flag the worker records gets its severity and parties from the trigger (receipt: shop, customer, approver)", async () => {
    const w = await awardWorld();
    const flag = await raise("award_same_device", "receipt", w.visit.receiptId, {
      shopId: w.shop.id,
      requestId: newId(),
      membershipId: w.member.id,
      signal: "ip+ua",
      party: "approver",
      matches: 1,
    });
    expect(flag).toMatchObject({
      severity: "high",
      shopId: w.shop.id,
      subjectUserId: w.customer.id,
      staffUserId: w.owner.id,
      resolution: null,
      failedResolution: null,
    });
    // A window entity names its parties in the details; an id that isn't a user is left out (foreign key).
    const player = await makeUser();
    const game = await raise(
      "game_score_implausible",
      "game_player_day",
      playerDayId(player.id, day),
      {
        userId: player.id,
        ukDay: day,
        reason: "too_fast",
        score: 4,
        gameMs: 900,
        drops: 4,
      },
    );
    expect(game).toMatchObject({
      severity: "low",
      subjectUserId: player.id,
      shopId: null,
      staffUserId: null,
    });
    const ghost = await raise("referral_velocity", "referrer_day", newId(), {
      userId: newId(),
      shopId: newId(),
      ukDay: day,
      qualified: 4,
    });
    expect(ghost).toMatchObject({ subjectUserId: null, shopId: null });
  });

  it("the backfill fills old rows once: a second run changes nothing", async () => {
    const w = await awardWorld();
    const ids = { dismissed: newId(), open: newId() };
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE fraud_flags DISABLE TRIGGER fraud_flags_fill`);
      await tx.execute(sql`
        INSERT INTO fraud_flags (id, rule, entity, entity_id, details, status, severity) VALUES
          (${ids.dismissed}, 'award_same_device', 'receipt', ${w.visit.receiptId},
           ${JSON.stringify({ shopId: w.shop.id, membershipId: w.member.id, signal: "ip+ua", party: "approver", matches: 1 })}::jsonb,
           'dismissed', 'medium'),
          (${ids.open}, 'referral_self', 'membership', ${w.member.id}, '{}'::jsonb, 'open', 'medium')`);
      await tx.execute(sql`ALTER TABLE fraud_flags ENABLE TRIGGER fraud_flags_fill`);
    });
    const [first] = await db().execute<{ n: number }>(
      sql`SELECT public.fraud_flags_backfill() AS n`,
    );
    expect(first?.n).toBeGreaterThanOrEqual(2);
    expect(await flagRow(ids.dismissed)).toMatchObject({
      severity: "high",
      shopId: w.shop.id,
      subjectUserId: w.customer.id,
      staffUserId: w.owner.id,
      resolution: "dismissed",
    });
    expect(await flagRow(ids.open)).toMatchObject({
      severity: "high",
      shopId: w.shop.id,
      subjectUserId: w.customer.id,
      resolution: null,
    });
    const [second] = await db().execute<{ n: number }>(
      sql`SELECT public.fraud_flags_backfill() AS n`,
    );
    expect(second?.n).toBe(0);
  });
});

describe("[P4-08] fraud_flags: who reads (owner, support, moderator only)", () => {
  it("the monitor's admins read a flag; finance, a shop's own team (any shop) and a customer read none", async () => {
    const w = await awardWorld();
    const flag = await openFlag({ shopId: w.shop.id, subjectUserId: w.customer.id });
    const read = (scope: Scope) =>
      withScope(scope, (q) =>
        q.select({ id: fraudFlags.id }).from(fraudFlags).where(eq(fraudFlags.id, flag.id)),
      );
    for (const role of ["owner", "support", "moderator"] as const)
      expect(await read((await admin(role)).scope)).toEqual([{ id: flag.id }]);
    expect(await read((await admin("finance")).scope)).toEqual([]);
    expect(
      await read(mintShopScope({ userId: w.owner.id, shopId: w.shop.id, role: "owner" })),
    ).toEqual([]);
    expect(
      await read(mintShopScope({ userId: w.staffer.id, shopId: w.shop.id, role: "staff" })),
    ).toEqual([]);
    expect(await read(mintCustomerScope({ userId: w.customer.id }))).toEqual([]);
  });

  it("finance and non-admin scopes update nothing (RLS), and moz_app holds no write grant beyond the four columns", async () => {
    const flag = await openFlag();
    const finance = await admin("finance");
    expect(
      await resolveAs(finance, flag.id, { status: "dismissed", resolution: "dismissed" }),
    ).toEqual([]);
    const boss = await admin("owner");
    expect(
      await pgCode(() =>
        withScope(boss.scope, (q) =>
          q.update(fraudFlags).set({ details: {} }).where(eq(fraudFlags.id, flag.id)),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(boss.scope, (q) => q.delete(fraudFlags).where(eq(fraudFlags.id, flag.id))),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(boss.scope, (q) =>
          q.insert(fraudFlags).values({ rule: "x", entity: "receipt", entityId: newId() }),
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P4-08] fraud_flags_resolve_guard, per role (M8)", () => {
  it("any monitor admin dismisses or confirms with no action; the money and team outcomes are owner/support only", async () => {
    const moderator = await admin("moderator");
    const a = await openFlag();
    expect(
      await resolveAs(moderator, a.id, { status: "dismissed", resolution: "dismissed" }),
    ).toHaveLength(1);
    expect(await flagRow(a.id)).toMatchObject({ status: "dismissed", resolvedBy: moderator.id });
    const b = await openFlag();
    expect(
      await resolveAs(moderator, b.id, { status: "confirmed", resolution: "no_action" }),
    ).toHaveLength(1);
    for (const resolution of [
      "customer_suspended",
      "reversal_requested",
      "staff_suspension_requested",
      "void_requested",
    ] as const) {
      const f = await openFlag();
      expect(
        await pgCode(() => resolveAs(moderator, f.id, { status: "confirmed", resolution })),
      ).toBe("42501");
    }
    const support = await admin("support");
    const c = await openFlag();
    expect(
      await resolveAs(support, c.id, { status: "confirmed", resolution: "reversal_requested" }),
    ).toHaveLength(1);
  });

  it("refuses a tampered transition: a worker outcome, a mismatched status, someone else as resolver, a reopen", async () => {
    const boss = await admin("owner");
    for (const resolution of [
      "reversed",
      "staff_suspended",
      "session_voided",
      "action_failed",
    ] as const) {
      const f = await openFlag();
      expect(await pgCode(() => resolveAs(boss, f.id, { status: "confirmed", resolution }))).toBe(
        "42501",
      );
    }
    const f = await openFlag();
    expect(
      await pgCode(() => resolveAs(boss, f.id, { status: "confirmed", resolution: "dismissed" })),
    ).toBeDefined();
    expect(
      await pgCode(() => resolveAs(boss, f.id, { status: "dismissed", resolution: "no_action" })),
    ).toBeDefined();
    const other = await makeUser();
    expect(
      await pgCode(() =>
        resolveAs(boss, f.id, {
          status: "dismissed",
          resolution: "dismissed",
          resolvedBy: other.id,
        }),
      ),
    ).toBe("42501");
    await resolveAs(boss, f.id, { status: "dismissed", resolution: "dismissed" });
    // Closed: never reopened or changed (a second admin's write is a conflict, 55000).
    expect(await pgCode(() => resolveAs(boss, f.id, { status: "open", resolution: null }))).toBe(
      "55000",
    );
    expect(
      await pgCode(() => resolveAs(boss, f.id, { status: "confirmed", resolution: "no_action" })),
    ).toBe("55000");
  });

  it("contact shop needs a non-empty plain message of ≤ 500 characters, set once", async () => {
    const support = await admin("support");
    const set = (contactMessage: string | null) => async () => {
      const f = await openFlag();
      return resolveAs(support, f.id, {
        status: "confirmed",
        resolution: "shop_contacted",
        contactMessage,
      });
    };
    expect(await pgCode(set(null))).toBe("23514");
    expect(await pgCode(set("   "))).toBe("23514");
    expect(await pgCode(set("x".repeat(501)))).toBe("23514");
    expect(await pgCode(set("bell \u0007 here"))).toBe("23514");
    expect(await pgCode(set("Please check receipt 1042.\nThanks."))).toBeUndefined();
    const f = await openFlag();
    expect(
      await pgCode(() =>
        resolveAs(support, f.id, {
          status: "confirmed",
          resolution: "no_action",
          contactMessage: "hello",
        }),
      ),
    ).toBeDefined();
  });

  it("the worker finishes or fails only its pending action; a retry asks for the same action, by owner/support", async () => {
    const boss = await admin("owner");
    const moderator = await admin("moderator");
    const open = await openFlag();
    expect(await pgCode(() => asWorker(open.id, { resolution: "reversed" }))).toBe("42501");
    expect(await pgCode(() => asWorker(open.id, { status: "dismissed" }))).toBe("42501");

    const f = await openFlag();
    await resolveAs(boss, f.id, { status: "confirmed", resolution: "reversal_requested" });
    expect(await pgCode(() => asWorker(f.id, { resolution: "staff_suspended" }))).toBe("42501");
    await asWorker(f.id, { resolution: "action_failed" });
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "action_failed",
      failedResolution: "reversal_requested",
    });
    expect(
      await pgCode(() =>
        resolveAs(boss, f.id, { status: "confirmed", resolution: "staff_suspension_requested" }),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        resolveAs(moderator, f.id, { status: "confirmed", resolution: "reversal_requested" }),
      ),
    ).toBe("42501");
    expect(
      await resolveAs(boss, f.id, { status: "confirmed", resolution: "reversal_requested" }),
    ).toHaveLength(1);
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "reversal_requested",
      failedResolution: null,
    });
    await asWorker(f.id, { resolution: "reversed" });
    expect(await flagRow(f.id)).toMatchObject({ status: "confirmed", resolution: "reversed" });
    expect(await pgCode(() => asWorker(f.id, { resolution: "action_failed" }))).toBe("42501");

    for (const [pending, done] of [
      ["staff_suspension_requested", "staff_suspended"],
      ["void_requested", "session_voided"],
    ] as const) {
      const g = await openFlag();
      await resolveAs(boss, g.id, { status: "confirmed", resolution: pending });
      await asWorker(g.id, { resolution: done });
      expect((await flagRow(g.id))?.resolution).toBe(done);
    }
  });

  it("[P5-14] a contact that couldn't be delivered: the worker fails it only, the message and closing time stay, owner/support retry it as it was", async () => {
    const boss = await admin("owner");
    const support = await admin("support");
    const moderator = await admin("moderator");
    const message = "Please check receipt 1042.";
    const f = await openFlag();
    await resolveAs(boss, f.id, {
      status: "confirmed",
      resolution: "shop_contacted",
      contactMessage: message,
    });
    const closedAt = (await flagRow(f.id))?.closedAt;
    expect(closedAt).toBeInstanceOf(Date);
    for (const resolution of ["reversed", "staff_suspended", "session_voided"] as const)
      expect(await pgCode(() => asWorker(f.id, { resolution }))).toBe("42501");
    await asWorker(f.id, { resolution: "action_failed" });
    expect(await flagRow(f.id)).toMatchObject({
      status: "confirmed",
      resolution: "action_failed",
      failedResolution: "shop_contacted",
      contactMessage: message,
      closedAt,
    });
    // The worker never puts it back, and a retry changes neither the action nor the message.
    expect(await pgCode(() => asWorker(f.id, { resolution: "shop_contacted" }))).toBe("42501");
    const retry = { status: "confirmed", resolution: "shop_contacted" } as const;
    expect(await pgCode(() => resolveAs(moderator, f.id, retry))).toBe("42501");
    expect(
      await pgCode(() => resolveAs(support, f.id, { ...retry, contactMessage: "Another text." })),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        resolveAs(support, f.id, { status: "confirmed", resolution: "reversal_requested" }),
      ),
    ).toBe("42501");
    expect(await resolveAs(support, f.id, retry)).toHaveLength(1);
    expect(await flagRow(f.id)).toMatchObject({
      resolution: "shop_contacted",
      failedResolution: null,
      contactMessage: message,
      closedAt,
    });
  });

  it("[P5-14] a message stays with a failed contact only, never with another failed action (CHECK, as the table owner)", async () => {
    const f = await openFlag();
    const set = (failedResolution: "shop_contacted" | "void_requested" | null) => () =>
      db()
        .update(fraudFlags)
        .set({
          status: "confirmed",
          resolution: "action_failed",
          failedResolution,
          contactMessage: "Hello.",
        })
        .where(eq(fraudFlags.id, f.id));
    expect(await pgCode(set("void_requested"))).toBe("23514");
    expect(await pgCode(set(null))).toBe("23514");
    expect(await pgCode(set("shop_contacted"))).toBeUndefined();
    // No outcome at all: the CHECK refuses it instead of passing on a NULL comparison.
    const noOutcome = await openFlag();
    for (const failedResolution of [null, "shop_contacted"] as const)
      expect(
        await pgCode(() =>
          db()
            .update(fraudFlags)
            .set({ resolution: null, failedResolution, contactMessage: "Hello." })
            .where(eq(fraudFlags.id, noOutcome.id)),
        ),
      ).toBe("23514");
  });

  it("the worker stamps the alert once; evidence is beyond every runtime role's grant", async () => {
    const f = await openFlag();
    await asWorker(f.id, { alertedAt: new Date() });
    expect(await pgCode(() => asWorker(f.id, { alertedAt: new Date(Date.now() + 1_000) }))).toBe(
      "42501",
    );
    expect(await pgCode(() => asWorker(f.id, { alertedAt: null }))).toBe("42501");
    expect(await pgCode(() => asWorker(f.id, { severity: "low" }))).toBe("42501");
    expect(await pgCode(() => asWorker(f.id, { subjectUserId: null }))).toBe("42501");
  });
});

describe("[P4-08] aggregates and the sweep cursor: the worker's only (S8)", () => {
  it("moz_app can't read or write them; the worker can", async () => {
    const shop = await makeShop();
    const u = await makeUser();
    const boss = await admin("owner");
    for (const t of [
      fraudAwardEvents,
      fraudShopAwardDays,
      fraudCustomerDays,
      fraudStaffCustomerWeeks,
      fraudCursors,
    ])
      expect(await pgCode(() => withScope(boss.scope, (q) => q.select().from(t).limit(1)))).toBe(
        "42501",
      );
    await withScope(SYSTEM, async (q) => {
      await q
        .insert(fraudShopAwardDays)
        .values({ shopId: shop.id, ukDay: "2026-12-11", n: 1, sumGold: 10 });
      await q.insert(fraudCustomerDays).values({ userId: u.id, ukDay: "2026-12-11", n: 1 });
      await q.insert(fraudCursors).values({ name: `fraud-device-${newId()}` });
    });
    expect(
      await pgCode(() =>
        withScope(SYSTEM, (q) => q.delete(fraudCursors).where(eq(fraudCursors.name, "x"))),
      ),
    ).toBe("42501");
  });
});

describe("[P4-08] device_signals: definers only (C-102, S3, M4, S2)", () => {
  const record = (
    scope: Scope,
    userId: string,
    ip: Buffer | null,
    opts: { fp?: Buffer | null; browser?: string; source?: string; kind?: string } = {},
  ) =>
    withScope(scope, (q) =>
      q.execute<{ ok: boolean }>(sql`
        SELECT public.device_signal_record(${userId}::uuid, ${opts.fp ?? null}::bytea, ${ip}::bytea,
          ${opts.browser ?? "Safari"}, ${opts.kind ?? "customer"}::device_signal_scope,
          ${opts.source ?? "request"}::device_signal_source) AS ok`),
    );
  const signIn = (userId: string, ip: Buffer | null, browser = "Safari", kind = "customer") =>
    dbAs("auth").execute<{ ok: boolean }>(sql`
      SELECT public.device_signal_record_sign_in(${userId}::uuid, NULL::bytea, ${ip}::bytea, ${browser},
        ${kind}::device_signal_scope) AS ok`);
  const rowsOf = (userId: string) =>
    db().select().from(deviceSignals).where(eq(deviceSignals.userId, userId));

  it("the web role records only its caller's own signal, with checked inputs; nobody reads the table directly", async () => {
    const c = await makeUser();
    const scope = mintCustomerScope({ userId: c.id });
    const [ok] = await record(scope, c.id, hash(1));
    expect(ok?.ok).toBe(true);
    await record(scope, c.id, hash(1));
    expect(await rowsOf(c.id)).toHaveLength(1);
    const other = await makeUser();
    expect(await pgCode(() => record(scope, other.id, hash(1)))).toBe("42501");
    expect(await pgCode(() => record(scope, c.id, hash(1, 31)))).toBe("22023");
    expect(await pgCode(() => record(scope, c.id, hash(1), { fp: hash(2, 33) }))).toBe("22023");
    expect(await pgCode(() => record(scope, c.id, hash(1), { browser: "x".repeat(21) }))).toBe(
      "22023",
    );
    expect(await pgCode(() => record(scope, c.id, hash(1), { browser: "Netscape" }))).toBe("22023");
    expect(await pgCode(() => record(scope, c.id, hash(1), { source: "marketing" }))).toBe("22P02");
    expect(await pgCode(() => record(scope, c.id, hash(1), { kind: "robot" }))).toBe("22P02");
    // Its own kind of scope only, and never a sign-in (the identity layer's).
    expect(await pgCode(() => record(scope, c.id, hash(1), { kind: "admin" }))).toBe("42501");
    expect(await pgCode(() => record(scope, c.id, hash(1), { source: "sign_in" }))).toBe("42501");
    expect(
      await pgCode(() => withScope(scope, (q) => q.select().from(deviceSignals).limit(1))),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(scope, (q) =>
          q
            .insert(deviceSignals)
            .values({ userId: c.id, browser: "Safari", scopeKind: "customer", source: "request" }),
        ),
      ),
    ).toBe("42501");
    // The web role can't use the identity layer's sign-in definer, nor the worker's counts.
    expect(
      await pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`SELECT public.device_signal_record_sign_in(${c.id}::uuid, NULL, NULL, 'Safari', 'customer')`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`SELECT * FROM public.shared_device_signals(${c.id}::uuid, ${other.id}::uuid)`,
          ),
        ),
      ),
    ).toBe("42501");
  });

  it("caps new rows at 50 per user per UK day (the 51st is a no-op); repeats still refresh", async () => {
    const c = await makeUser();
    const scope = mintCustomerScope({ userId: c.id });
    await withScope(scope, async (q) => {
      for (let i = 1; i <= 50; i += 1)
        await q.execute(
          sql`SELECT public.device_signal_record(${c.id}::uuid, NULL, ${hash(i)}::bytea, 'Chrome', 'customer', 'request')`,
        );
    });
    const [capped] = await record(scope, c.id, hash(51), { browser: "Chrome" });
    expect(capped?.ok).toBe(false);
    expect(await rowsOf(c.id)).toHaveLength(50);
    const [again] = await record(scope, c.id, hash(7), { browser: "Chrome" });
    expect(again?.ok).toBe(true);
  });

  it("shared keys: a NULL IP never matches; in-shop-only matches have no outside-shop key; counts only", async () => {
    const staff = await makeUser();
    const customer = await makeUser();
    const team = mintShopScope({ userId: staff.id, shopId: newId(), role: "staff" });
    const count = async (a: string, b: string) =>
      (
        await withScope(SYSTEM, (q) =>
          q.execute<{ shared: number; outside_shop: number }>(
            sql`SELECT * FROM public.shared_device_signals(${a}::uuid, ${b}::uuid)`,
          ),
        )
      )[0];
    await record(team, staff.id, null, { source: "approval", kind: "team" });
    await record(mintCustomerScope({ userId: customer.id }), customer.id, null);
    expect(await count(staff.id, customer.id)).toEqual({ shared: 0, outside_shop: 0 });
    // Shop Wi-Fi: both captured in-shop (approval, request) → shared but not outside the shop.
    await record(team, staff.id, hash(9), { source: "approval", kind: "team" });
    await record(mintCustomerScope({ userId: customer.id }), customer.id, hash(9));
    expect(await count(staff.id, customer.id)).toEqual({ shared: 1, outside_shop: 0 });
    // The staff member signs in on the customer's device (then signs out): outside the shop.
    await signIn(staff.id, hash(9));
    expect(await count(staff.id, customer.id)).toEqual({ shared: 1, outside_shop: 1 });
    expect(await count(staff.id, staff.id)).toEqual({ shared: 0, outside_shop: 0 });
  });

  it("accounts per device key: customer sign-ins only (in-shop captures and team sign-ins don't count)", async () => {
    const ip = hash(200 + Math.floor(Math.random() * 50));
    const people = await Promise.all([1, 2, 3, 4, 5].map(() => makeUser()));
    for (const p of people.slice(0, 4)) await signIn(p.id, ip, "Firefox");
    await signIn(people[4]?.id ?? "", ip, "Firefox", "team");
    for (const p of people)
      await record(mintCustomerScope({ userId: p.id }), p.id, ip, { browser: "Edge" });
    const seen = async (browser: string) =>
      (
        await withScope(SYSTEM, (q) =>
          q.execute<{ n: number }>(
            sql`SELECT public.device_accounts_seen('browser', ${browser}, NULL, ${ip}::bytea, now() - interval '30 days') AS n`,
          ),
        )
      )[0]?.n;
    expect(await seen("Firefox")).toBe(4);
    expect(await seen("Edge")).toBe(0);
  });
});

describe("[P4-08] game_session_void (C-307, H3)", () => {
  it("takes a scored game off the board, recomputes the best, leaves the bonus; only the worker; once", async () => {
    const c = await makeUser();
    const session = async (score: number) => {
      const [row] = await db()
        .insert(gameSessions)
        .values({
          userId: c.id,
          ukDay: "2000-01-01",
          weekStart: "2000-01-01",
          status: "scored",
          submittedAt: new Date(),
          score,
          gameMs: score * 400 + 400,
          drops: [400],
          perfects: 0,
          payloadHash: hash(3),
        })
        .returning({ id: gameSessions.id });
      return row?.id ?? "";
    };
    const best = await session(40);
    await session(12);
    await db().insert(gameProfiles).values({ userId: c.id, bestScore: 40 });
    const voidIt = (scope: Scope, id: string) =>
      withScope(scope, (q) =>
        q.execute<{ ok: boolean }>(sql`SELECT public.game_session_void(${id}::uuid) AS ok`),
      );
    expect(await pgCode(() => voidIt(mintCustomerScope({ userId: c.id }), best))).toBe("42501");
    expect((await voidIt(SYSTEM, best))[0]?.ok).toBe(true);
    const [s] = await db().select().from(gameSessions).where(eq(gameSessions.id, best));
    expect(s).toMatchObject({ status: "voided", score: 40 });
    const [p] = await db().select().from(gameProfiles).where(eq(gameProfiles.userId, c.id));
    expect(p?.bestScore).toBe(12);
    expect((await voidIt(SYSTEM, best))[0]?.ok).toBe(false);
  });
});

describe("[P4-08] retention, erasure and the DSAR export (S7)", () => {
  it("purges signals at 90 days and each counter past its window; the guard refuses younger rows", async () => {
    const u = await makeUser();
    const shop = await makeShop();
    const staff = await makeUser();
    const londonDay = (daysAgo: number) =>
      new Date(Date.now() - daysAgo * DAY).toLocaleDateString("en-CA", {
        timeZone: "Europe/London",
      });
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const [oldSig, newSig] = [newId(), newId()];
    await db()
      .insert(deviceSignals)
      .values([
        {
          id: oldSig,
          userId: u.id,
          browser: "Safari",
          scopeKind: "customer",
          source: "sign_in",
          firstSeenAt: ago(95),
          lastSeenAt: ago(91),
        },
        {
          id: newSig,
          userId: u.id,
          browser: "Chrome",
          scopeKind: "customer",
          source: "sign_in",
          firstSeenAt: ago(95),
          lastSeenAt: ago(89),
        },
      ]);
    await db()
      .insert(fraudCustomerDays)
      .values([
        { userId: u.id, ukDay: londonDay(8), n: 1 },
        { userId: u.id, ukDay: londonDay(6), n: 1 },
      ]);
    await db()
      .insert(fraudShopAwardDays)
      .values([
        { shopId: shop.id, ukDay: londonDay(36), n: 1, sumGold: 5 },
        { shopId: shop.id, ukDay: londonDay(34), n: 1, sumGold: 5 },
      ]);
    await db()
      .insert(fraudStaffCustomerWeeks)
      .values([
        {
          staffUserId: staff.id,
          customerUserId: u.id,
          shopId: shop.id,
          weekStart: londonDay(43),
          n: 1,
        },
        {
          staffUserId: staff.id,
          customerUserId: u.id,
          shopId: shop.id,
          weekStart: londonDay(41),
          n: 1,
        },
      ]);
    const w = await awardWorld();
    const w2 = await awardWorld();
    await db()
      .insert(fraudAwardEvents)
      .values([
        { receiptId: w.visit.receiptId, processedAt: ago(91) },
        { receiptId: w2.visit.receiptId, processedAt: ago(89) },
      ]);
    for (const rule of [
      "deviceSignalRows",
      "fraudCustomerDays",
      "fraudShopAwardDays",
      "fraudStaffCustomerWeeks",
      "fraudAwardEvents",
    ] as const)
      await purgeBatch(SYSTEM, rule, 1_000);
    expect(
      (await db().select().from(deviceSignals).where(eq(deviceSignals.userId, u.id))).map(
        (r) => r.id,
      ),
    ).toEqual([newSig]);
    expect(
      (await db().select().from(fraudCustomerDays).where(eq(fraudCustomerDays.userId, u.id))).map(
        (r) => r.ukDay,
      ),
    ).toEqual([londonDay(6)]);
    expect(
      (
        await db().select().from(fraudShopAwardDays).where(eq(fraudShopAwardDays.shopId, shop.id))
      ).map((r) => r.ukDay),
    ).toEqual([londonDay(34)]);
    expect(
      (
        await db()
          .select()
          .from(fraudStaffCustomerWeeks)
          .where(eq(fraudStaffCustomerWeeks.shopId, shop.id))
      ).map((r) => r.weekStart),
    ).toEqual([londonDay(41)]);
    expect(
      await db()
        .select()
        .from(fraudAwardEvents)
        .where(eq(fraudAwardEvents.receiptId, w.visit.receiptId)),
    ).toEqual([]);
    expect(
      await db()
        .select()
        .from(fraudAwardEvents)
        .where(eq(fraudAwardEvents.receiptId, w2.visit.receiptId)),
    ).toHaveLength(1);
    // The worker's own DELETE of a row the schedule keeps is refused by the guard.
    expect(
      await pgCode(() =>
        withScope(SYSTEM, (q) => q.delete(deviceSignals).where(eq(deviceSignals.id, newSig))),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(SYSTEM, (q) =>
          q.delete(fraudCustomerDays).where(eq(fraudCustomerDays.userId, u.id)),
        ),
      ),
    ).toBe("42501");
  });

  it("erasure deletes the customer's signals and counters at once; their flags stay, pseudonymous", async () => {
    const w = await awardWorld();
    await db().insert(deviceSignals).values({
      userId: w.customer.id,
      browser: "Safari",
      scopeKind: "customer",
      source: "sign_in",
    });
    await db()
      .insert(fraudCustomerDays)
      .values({ userId: w.customer.id, ukDay: "2026-12-11", n: 3 });
    await db().insert(fraudStaffCustomerWeeks).values({
      staffUserId: w.owner.id,
      customerUserId: w.customer.id,
      shopId: w.shop.id,
      weekStart: "2026-12-07",
      n: 2,
    });
    const flag = await openFlag({
      subjectUserId: w.customer.id,
      shopId: w.shop.id,
      status: "dismissed",
    });
    const boss = await admin("owner");
    const opened = await openCustomerDataRequest(boss.scope, {
      userId: w.customer.id,
      kind: "deletion",
      ip: "203.0.113.9",
    });
    await runCustomerEraseJob({ requestId: opened.request.id }, boss.scope);
    expect(
      await db().select().from(deviceSignals).where(eq(deviceSignals.userId, w.customer.id)),
    ).toEqual([]);
    expect(
      await db()
        .select()
        .from(fraudCustomerDays)
        .where(eq(fraudCustomerDays.userId, w.customer.id)),
    ).toEqual([]);
    expect(
      await db()
        .select()
        .from(fraudStaffCustomerWeeks)
        .where(eq(fraudStaffCustomerWeeks.customerUserId, w.customer.id)),
    ).toEqual([]);
    expect(await flagRow(flag.id)).toMatchObject({ subjectUserId: w.customer.id });
  });

  it("DSAR: closed flags by subject (customer) or staff (team member), the other party absent; open withheld; signals without hashes", async () => {
    const w = await awardWorld();
    const details = {
      shopId: w.shop.id,
      requestId: newId(),
      membershipId: w.member.id,
      signal: "browser+ip",
      party: "approver",
      matches: 2,
      outsideShop: 1,
    };
    await openFlag({
      rule: "award_same_device",
      entityId: w.visit.receiptId,
      details,
      status: "dismissed",
      staffUserId: w.staffer.id,
    });
    await openFlag({
      rule: "award_to_team_member",
      entityId: newId(),
      subjectUserId: w.customer.id,
      staffUserId: w.staffer.id,
      details: { shopId: w.shop.id },
    });
    await db()
      .insert(deviceSignals)
      .values({
        userId: w.customer.id,
        browser: "Safari",
        ipHash: hash(5),
        fpHash: hash(6),
        scopeKind: "customer",
        source: "request",
      });

    const mine = await readDsarData(SYSTEM, w.customer.id, () => "");
    expect(mine["fraud_checks"]).toEqual([
      expect.objectContaining({
        rule: "award_same_device",
        your_part: "customer",
        outcome: "dismissed",
        details: { signal: "browser+ip", party: "approver", matches: 2, outsideShop: 1 },
      }),
    ]);
    expect(mine["device_signals"]).toEqual([expect.objectContaining({ browser: "Safari" })]);
    expect(Object.keys(mine["device_signals"]?.[0] ?? {}).sort()).toEqual([
      "browser",
      "first_seen_at",
      "last_seen_at",
    ]);
    const theirs = await readDsarData(SYSTEM, w.staffer.id, () => "");
    expect(theirs["fraud_checks"]).toEqual([
      expect.objectContaining({
        rule: "award_same_device",
        your_part: "team member",
        outcome: "dismissed",
      }),
    ]);
    expect(JSON.stringify(mine)).not.toContain(w.staffer.id);
    for (const id of [w.customer.id, w.member.id]) expect(JSON.stringify(theirs)).not.toContain(id);
    expect(JSON.stringify(mine)).not.toContain(hash(5).toString("hex"));
  });
});

describe("[P4-08] admin_overview(): open flags by severity for owner, support and moderator", () => {
  it("counts open flags by severity; NULL for finance", async () => {
    const overview = (a: Admin) =>
      withScope(a.scope, async (q) => {
        const [row] = await q.execute<{ o: { fraudOpen: Record<string, number> | null } }>(
          sql`SELECT public.admin_overview() AS o`,
        );
        return row?.o.fraudOpen ?? null;
      });
    const moderator = await admin("moderator");
    const before = await overview(moderator);
    await openFlag({ severity: "high" });
    await openFlag({ severity: "low" });
    await openFlag({ severity: "low", status: "dismissed" });
    const after = await overview(moderator);
    expect(after).toEqual({
      high: (before?.high ?? 0) + 1,
      medium: before?.medium ?? 0,
      low: (before?.low ?? 0) + 1,
    });
    expect(await overview(await admin("support"))).toEqual(after);
    expect(await overview(await admin("finance"))).toBeNull();
  });
});
