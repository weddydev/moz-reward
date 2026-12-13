import { randomBytes } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ukDayKey, ukMonthKey, windowEntityId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { auditLogs, deviceSignals, fraudCursors, fraudFlags } from "@/server/db/schema";
import { FRAUD_DEVICE_SWEEP, sweepDeviceSignals } from "@/server/jobs/fraud-device-sweep";
import { alertFlags, realertStaleFlags, recordFlags } from "@/server/jobs/fraud-flags";
import { HANDLERS } from "@/server/jobs/handlers";
import { type Alerter, createAlerter, type DeliveredAlert } from "@/server/ops/alerts";
import { transaction, withScope } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * [P4-08] the device sweep `scheduled:fraud-device` (plan §2 rules 6 and 6b; design check S2, S3, S8): every 5 minutes,
 * under `timedSweep`, it reads device signals first seen since its `fraud_cursors` row (keyset, ≤ 500 per run) and
 * raises `device_many_accounts` (more than 3 customer accounts signed in on one device key in 30 days; in-shop
 * captures don't count) and `device_signal_cap` (a user's 50th new signal of the UK day). One `system.sweep` audit row
 * with counts; a rerun with nothing new processes nothing.
 */

/**
 * Records every raise as delivered. Not `createAlerter`: its per-kind window (1 ms, then 6 and 12 ms as the streak
 * grows) held back a second `fraud.flag` raised within it, so the flag was stamped and counted but never reached
 * `sent` (batch test `[1, 0, 1]`, CI 49076772236 and 1 in 5 local runs; KI-253). Windowing is `alerts.ts`'s own test.
 */
const capture = (): { sent: DeliveredAlert[]; alerter: Alerter } => {
  const sent: DeliveredAlert[] = [];
  return {
    sent,
    alerter: {
      raise: async (a) => {
        sent.push({ ...a, suppressed: 0, summary: false, at: new Date() });
        return "sent";
      },
      flush: async () => 0,
    },
  };
};

/**
 * The sweep with no settle margin, so a test's fresh signals are swept at once (P4-C close: production waits 30 s, so
 * a capture whose transaction commits late is never skipped; the margin's own tests below use the default).
 */
const sweep = (deps: Parameters<typeof sweepDeviceSignals>[0] = {}) =>
  sweepDeviceSignals({ settleMs: 0, ...deps });

/** Sweeps until nothing is left, so a test starts from an empty backlog. */
const drain = async (): Promise<void> => {
  for (let i = 0; i < 100 && (await sweep(capture())).processed > 0; i++);
};

/**
 * Time passes for the device signals: every signal and the sweep's bookmark move back `seconds` together, so their
 * order (and the keyset) holds while the rows age past the settle margin or into an earlier UK day.
 */
const letTimePass = async (seconds: number): Promise<void> => {
  const by = sql`make_interval(secs => ${seconds})`;
  await db().execute(
    sql`UPDATE device_signals SET first_seen_at = first_seen_at - ${by}, last_seen_at = last_seen_at - ${by}`,
  );
  await db().execute(
    sql`UPDATE fraud_cursors SET cursor_created_at = cursor_created_at - ${by} WHERE name = ${FRAUD_DEVICE_SWEEP}`,
  );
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
    await sweep(capture());
    expect(await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip))).toEqual([]);

    const fourth = await makeUser();
    await signIn(fourth.id, ip);
    await sweep(capture());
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
    await sweep(capture());
    expect((await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip8)))[0]?.severity).toBe(
      "medium",
    );
  });

  it("[P4-08] shop Wi-Fi: 5 customers requesting on one shop IP + browser (in-shop captures) raise nothing (S2)", async () => {
    const ip = randomBytes(32);
    for (const u of await accounts(5)) await inShop(u.id, ip);
    await sweep(capture());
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
    await sweep(capture());
    expect(await flagsOf(FRAUD_RULES.deviceManyAccounts, deviceEntity(ip))).toEqual([]);
  });
});

describe("[P4-08] rule 6b: the device signal cap", () => {
  it("[P4-08] 49 new rows today not flagged; the 50th (the cap) flagged low; the 51st dropped by the definer", async () => {
    const u = await makeUser();
    for (let i = 0; i < 49; i++) await signIn(u.id, randomBytes(32));
    await sweep(capture());
    const entity = windowEntityId("user_day", [u.id, ukDayKey(new Date())]);
    expect(await flagsOf(FRAUD_RULES.deviceSignalCap, entity)).toEqual([]);

    await signIn(u.id, randomBytes(32));
    await signIn(u.id, randomBytes(32));
    await sweep(capture());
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
    await drain();
    const ip = randomBytes(32);
    for (const u of await accounts(4)) await signIn(u.id, ip);
    // The scheduled run keeps the 30 s settle margin: the signals are a minute old when it runs.
    await letTimePass(60);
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
    while ((await sweep(capture())).processed > 0);
    for (const u of await accounts(5)) await signIn(u.id, randomBytes(32));
    expect(await sweep({ ...capture(), batch: 2 })).toMatchObject({ processed: 2 });
    expect(await sweep({ ...capture(), batch: 2 })).toMatchObject({ processed: 2 });
    expect(await sweep({ ...capture(), batch: 2 })).toMatchObject({ processed: 1 });
    expect(await sweep({ ...capture(), batch: 2 })).toMatchObject({ processed: 0 });
  });

  it("[P4-08] new flags raise fraud.flag alerts (ids only)", async () => {
    const ip = randomBytes(32);
    for (const u of await accounts(4)) await signIn(u.id, ip);
    const box = capture();
    await sweep(box);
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

describe("[P4-08] P4-C close: code review MEDIUM 5: no rule 6b flag lost to the clock", () => {
  it("[P4-08] P4-C close: a signal whose capture commits after a sweep moved on is still swept (30 s settle margin)", async () => {
    await drain();
    // Production's bookmark is always at least the margin old (drain() ran with none).
    await letTimePass(60);
    const a = await makeUser();
    const b = await makeUser();
    await signIn(a.id, randomBytes(32));
    // Inside the settle margin: the sweep leaves it (and the bookmark) alone.
    expect(await sweepDeviceSignals(capture())).toMatchObject({ processed: 0 });
    // b's capture began 5 s before a's (first_seen_at is its transaction's start) and commits only now.
    await signIn(b.id, randomBytes(32));
    await db().execute(sql`
      UPDATE device_signals SET first_seen_at = first_seen_at - interval '5 seconds'
      WHERE user_id = ${b.id}::uuid`);
    await letTimePass(60);
    expect(await sweepDeviceSignals(capture())).toMatchObject({ processed: 2 });
    const [aRow] = await db()
      .select({ id: deviceSignals.id })
      .from(deviceSignals)
      .where(eq(deviceSignals.userId, a.id));
    const [cursor] = await db()
      .select()
      .from(fraudCursors)
      .where(eq(fraudCursors.name, FRAUD_DEVICE_SWEEP));
    expect(cursor?.cursorId).toBe(aRow?.id);
  });

  it("[P4-08] P4-C close: yesterday's 50th signal swept after midnight raises the cap flag for its own UK day", async () => {
    await drain();
    const u = await makeUser();
    for (let i = 0; i < 50; i++) await signIn(u.id, randomBytes(32));
    // The sweep runs the next UK day (or a backlog held these rows past midnight).
    await letTimePass(26 * 3600);
    const [row] = await db()
      .select({ at: sql<string>`max(${deviceSignals.firstSeenAt})::text` })
      .from(deviceSignals)
      .where(eq(deviceSignals.userId, u.id));
    const day = ukDayKey(
      new Date(Date.parse(row?.at.replace(" ", "T").replace(/\+00$/, "Z") ?? "")),
    );
    expect(day).not.toBe(ukDayKey(new Date()));
    await sweep(capture());
    const flags = await flagsOf(
      FRAUD_RULES.deviceSignalCap,
      windowEntityId("user_day", [u.id, day]),
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]?.details).toMatchObject({ userId: u.id, ukDay: day, rows: 50 });
    // Nothing for today: today has none of these signals.
    expect(
      await flagsOf(
        FRAUD_RULES.deviceSignalCap,
        windowEntityId("user_day", [u.id, ukDayKey(new Date())]),
      ),
    ).toEqual([]);
  });
});

describe("[P4-08] P4-C close: code review MEDIUM 6: a fraud.flag alert lost to a long email outage goes out later", () => {
  const SYSTEM = systemScope("P4-C close tests: fraud.flag re-alert pass");
  const failing = () =>
    createAlerter({
      redis: limiterRedis,
      send: async () => {
        throw new Error("email provider down");
      },
      windowMs: 1,
      keyPrefix: `t-${newId()}`,
    });

  /** A cap flag recorded like a rule job does, its alert failing every retry until the job dead-letters. */
  const deadLetteredFlag = async (): Promise<string> => {
    const u = await makeUser();
    const ukDay = ukDayKey(new Date());
    const flag = {
      rule: FRAUD_RULES.deviceSignalCap,
      entity: "user_day" as const,
      entityId: windowEntityId("user_day", [u.id, ukDay]),
      details: { userId: u.id, ukDay, rows: 50 },
    };
    await transaction(SYSTEM, (tx) =>
      recordFlags(
        SYSTEM,
        [flag],
        {
          audit: (f) => ({
            action: "fraud_flag.raise_device",
            entity: f.entity,
            entityId: f.entityId,
            meta: { rule: f.rule },
          }),
        },
        tx,
      ),
    );
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(alertFlags(SYSTEM, [flag], { alerter: failing() })).rejects.toThrow(
        /not delivered/,
      );
    const [row] = await flagsOf(flag.rule, flag.entityId);
    expect(row?.alertedAt).toBeNull();
    return row?.id ?? "";
  };

  const age = (ids: string[], minutes: number) =>
    db().execute(sql`
      UPDATE fraud_flags SET created_at = created_at - make_interval(mins => ${minutes})
      WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);

  const sentFor = (box: { sent: DeliveredAlert[] }, id: string) =>
    box.sent.filter(
      (a) => a.kind === "fraud.flag" && (a.detail as { flagId?: string }).flagId === id,
    );

  /** Stamps whatever stale flags earlier files left, so the batch counts below are this test's own. */
  const drainRealerts = async (): Promise<void> => {
    for (let i = 0; i < 100 && (await realertStaleFlags(SYSTEM, capture())) > 0; i++);
  };

  it("[P4-08] P4-C close: the device sweep alerts a dead-lettered flag once, 10 minutes on; a fresh one is left to its job", async () => {
    const id = await deadLetteredFlag();
    const box = capture();
    await sweep(box);
    expect(sentFor(box, id)).toEqual([]); // under 10 minutes old: its own job's retries still own it

    await age([id], 11);
    const later = capture();
    await sweep(later);
    expect(sentFor(later, id)).toHaveLength(1);
    expect(sentFor(later, id)[0]?.detail).toEqual({
      flagId: id,
      rule: FRAUD_RULES.deviceSignalCap,
      severity: "low",
    });
    const [row] = await db().select().from(fraudFlags).where(eq(fraudFlags.id, id));
    expect(row?.alertedAt).toBeInstanceOf(Date);

    const again = capture();
    await sweep(again);
    expect(sentFor(again, id)).toEqual([]);
  });

  it("[P4-08] P4-C close: the pass is batch-limited, oldest first, and a failed delivery doesn't fail the sweep", async () => {
    await drain();
    await drainRealerts();
    const ids = [await deadLetteredFlag(), await deadLetteredFlag(), await deadLetteredFlag()];
    await age(ids, 30);
    await age([ids[0]!], 2); // the oldest

    // Still down: the sweep itself finishes; nothing is stamped.
    expect(await sweep({ alerter: failing(), realertBatch: 2 })).toMatchObject({ realerted: 0 });

    const first = capture();
    expect(await realertStaleFlags(SYSTEM, { ...first, batch: 2 })).toBe(2);
    expect(sentFor(first, ids[0]!)).toHaveLength(1);
    const second = capture();
    expect(await realertStaleFlags(SYSTEM, { ...second, batch: 2 })).toBe(1);
    expect(ids.map((id) => sentFor(first, id).length + sentFor(second, id).length)).toEqual([
      1, 1, 1,
    ]);
    expect(await realertStaleFlags(SYSTEM, { ...capture(), batch: 2 })).toBe(0);
  });
});
