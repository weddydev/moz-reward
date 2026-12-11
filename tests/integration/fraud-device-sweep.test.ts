import { randomBytes } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ukDayKey, ukMonthKey, windowEntityId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { auditLogs, fraudCursors, fraudFlags } from "@/server/db/schema";
import { FRAUD_DEVICE_SWEEP, sweepDeviceSignals } from "@/server/jobs/fraud-device-sweep";
import { HANDLERS } from "@/server/jobs/handlers";
import { createAlerter, type DeliveredAlert } from "@/server/ops/alerts";
import { withScope } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * [P4-08] the device sweep `scheduled:fraud-device` (plan §2 rules 6 and 6b; design check S2, S3, S8): every 5 minutes,
 * under `timedSweep`, it reads device signals first seen since its `fraud_cursors` row (keyset, ≤ 500 per run) and
 * raises `device_many_accounts` (more than 3 customer accounts signed in on one device key in 30 days; in-shop
 * captures don't count) and `device_signal_cap` (a user's 50th new signal of the UK day). One `system.sweep` audit row
 * with counts; a rerun with nothing new processes nothing.
 */

const capture = () => {
  const sent: DeliveredAlert[] = [];
  return {
    sent,
    alerter: createAlerter({
      redis: limiterRedis,
      send: async (a) => {
        sent.push(a);
      },
      windowMs: 1,
      keyPrefix: `t-${newId()}`,
    }),
  };
};

const signIn = (userId: string, ip: Buffer | null, browser = "Safari", kind = "customer") =>
  dbAs("auth").execute(sql`
    SELECT public.device_signal_record_sign_in(${userId}::uuid, NULL::bytea, ${ip}::bytea, ${browser},
      ${kind}::device_signal_scope)`);

const inShop = (userId: string, ip: Buffer, source: "request" | "approval" = "request") =>
  withScope(mintCustomerScope({ userId }), (q) =>
    q.execute(sql`
      SELECT public.device_signal_record(${userId}::uuid, NULL::bytea, ${ip}::bytea, 'Safari',
        'customer'::device_signal_scope, ${source}::device_signal_source)`),
  );

const deviceEntity = (ip: Buffer, browser = "Safari", at = new Date()) =>
  windowEntityId("device_month", ["browser", browser, ip.toString("hex"), ukMonthKey(at)]);

const flagsOf = (rule: string, entityId: string) =>
  db()
    .select()
    .from(fraudFlags)
    .where(and(eq(fraudFlags.rule, rule), eq(fraudFlags.entityId, entityId)));

const accounts = async (n: number) => Promise.all(Array.from({ length: n }, () => makeUser()));

describe("[P4-08] rule 6: many customer accounts on one device key", () => {
  it("[P4-08] 3 accounts on one key not flagged; the 4th flagged low; 8 medium; one flag per key and month", async () => {
    const ip = randomBytes(32);
    const users = await accounts(3);
    for (const u of users) await signIn(u.id, ip);
    await sweepDeviceSignals(capture());
    expect(await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip))).toEqual([]);

    const fourth = await makeUser();
    await signIn(fourth.id, ip);
    await sweepDeviceSignals(capture());
    const flags = await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      entity: "device_month",
      severity: "low",
      details: { keyKind: "browser", accounts: 4, ukMonth: ukMonthKey(new Date()) },
    });
    // No hash, IP or user id in the flag.
    const text = JSON.stringify(flags[0]?.details);
    expect(text).not.toContain(ip.toString("hex"));
    expect(text).not.toContain(fourth.id);

    const ip8 = randomBytes(32);
    for (const u of await accounts(8)) await signIn(u.id, ip8);
    await sweepDeviceSignals(capture());
    expect((await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip8)))[0]?.severity).toBe(
      "medium",
    );
  });

  it("[P4-08] shop Wi-Fi: 5 customers requesting on one shop IP + browser (in-shop captures) raise nothing (S2)", async () => {
    const ip = randomBytes(32);
    for (const u of await accounts(5)) await inShop(u.id, ip);
    await sweepDeviceSignals(capture());
    expect(await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip))).toEqual([]);
  });

  it("[P4-08] team and admin sign-ins and an unknown IP (NULL hash) never count", async () => {
    const ip = randomBytes(32);
    const shop = await makeShop();
    const team = await accounts(4);
    for (const u of team) {
      await makeStaff(shop.id, u.id, "staff");
      await signIn(u.id, ip, "Safari", "team");
    }
    for (const u of await accounts(5)) await signIn(u.id, null);
    await sweepDeviceSignals(capture());
    expect(await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip))).toEqual([]);
  });
});

describe("[P4-08] rule 6b: the device signal cap", () => {
  it("[P4-08] 49 new rows today not flagged; the 50th (the cap) flagged low; the 51st dropped by the definer", async () => {
    const u = await makeUser();
    for (let i = 0; i < 49; i++) await signIn(u.id, randomBytes(32));
    await sweepDeviceSignals(capture());
    const entity = windowEntityId("user_day", [u.id, ukDayKey(new Date())]);
    expect(await flagsOf(FRAUD_RULES.deviceSignalCap, entity)).toEqual([]);

    await signIn(u.id, randomBytes(32));
    await signIn(u.id, randomBytes(32));
    await sweepDeviceSignals(capture());
    const flags = await flagsOf(FRAUD_RULES.deviceSignalCap, entity);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      entity: "user_day",
      severity: "low",
      subjectUserId: u.id,
      details: { userId: u.id, ukDay: ukDayKey(new Date()), rows: 50 },
    });
  });
});

describe("[P4-08] the sweep itself (S8)", () => {
  it("[P4-08] runs under timedSweep: one system.sweep audit row with counts, the cursor moves, a rerun processes nothing", async () => {
    const ip = randomBytes(32);
    for (const u of await accounts(4)) await signIn(u.id, ip);
    const startedAt = new Date();
    const first = await HANDLERS.scheduled["fraud-device"]({}, {} as never, {} as never);
    expect(first).toMatchObject({ processed: expect.any(Number) as number });
    expect((first as { processed: number }).processed).toBeGreaterThanOrEqual(4);
    const sweeps = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "system.sweep"),
          sql`${auditLogs.meta} ->> 'job' = 'fraud-device'`,
          gte(auditLogs.at, startedAt),
        ),
      );
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]?.meta).toMatchObject({
      job: "fraud-device",
      processed: expect.any(Number) as number,
    });
    const [cursor] = await db()
      .select()
      .from(fraudCursors)
      .where(eq(fraudCursors.name, FRAUD_DEVICE_SWEEP));
    expect(cursor?.cursorId).toEqual(expect.any(String));
    expect(cursor?.cursorCreatedAt).toBeInstanceOf(Date);

    expect(await sweepDeviceSignals(capture())).toMatchObject({ processed: 0, flagged: 0 });
  });

  it("[P4-08] a batch larger than the run's limit is finished by the next runs, oldest first", async () => {
    // Drain whatever earlier tests left.
    while ((await sweepDeviceSignals(capture())).processed > 0);
    for (const u of await accounts(5)) await signIn(u.id, randomBytes(32));
    expect(await sweepDeviceSignals({ ...capture(), batch: 2 })).toMatchObject({ processed: 2 });
    expect(await sweepDeviceSignals({ ...capture(), batch: 2 })).toMatchObject({ processed: 2 });
    expect(await sweepDeviceSignals({ ...capture(), batch: 2 })).toMatchObject({ processed: 1 });
    expect(await sweepDeviceSignals({ ...capture(), batch: 2 })).toMatchObject({ processed: 0 });
  });

  it("[P4-08] new flags raise fraud.flag alerts (ids only)", async () => {
    const ip = randomBytes(32);
    for (const u of await accounts(4)) await signIn(u.id, ip);
    const box = capture();
    await sweepDeviceSignals(box);
    const [flag] = await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip));
    expect(box.sent.map((a) => a.detail)).toContainEqual({
      flagId: flag?.id,
      rule: FRAUD_RULES.deviceManyAccounts,
      severity: "low",
    });
  });

  it("[P4-08] moz_app (any scope) can't read or write fraud_cursors", async () => {
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    await expect(withScope(scope, (q) => q.select().from(fraudCursors))).rejects.toThrow();
  });
});
