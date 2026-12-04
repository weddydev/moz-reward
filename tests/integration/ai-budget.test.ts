import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type CustomerScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, featureFlags, outbox } from "@/server/db/schema";
import { env } from "@/server/env";
import { switchOffAiHelp } from "@/server/jobs/ai-cap-job";
import * as outboxWriter from "@/server/jobs/outbox";
import { opsAlert } from "@/server/security/alert";
import { limiterRedis } from "@/server/security/rate-limit";
import { withAiBudget } from "@/server/services/ai-budget";
import { makeUser } from "@/server/testing/factories";

/** P3-02 step C: the AI spend budget and the cut-off at the cap (plan §3). No provider is called. */
vi.mock("@/server/security/alert", () => ({ securityAlert: vi.fn(), opsAlert: vi.fn() }));

const FLAG = "ai_review_help";
const JOB = "ai-cap-reached";
const DAY = "2026-12-05";
const NOON = new Date(`${DAY}T12:00:00Z`);
/** 1p a call at worst. */
const COST = 10_000;
const ROOMY = { capPence: 2000, worstCaseMicros: COST };
const roomFor = (calls: number) => ({ capPence: calls, worstCaseMicros: COST });
const later = (ms: number) => new Date(NOON.getTime() + ms);

const customer = async () => mintCustomerScope({ userId: (await makeUser()).id });
const customers = (n: number) => Promise.all(Array.from({ length: n }, customer));
const ok = (costMicros?: number) => () => Promise.resolve({ value: "draft", costMicros });

/** A provider call that answers only when told to. */
function hanging() {
  let answer!: () => void;
  const done = new Promise<{ value: string; costMicros: number }>((resolve) => {
    answer = () => {
      resolve({ value: "draft", costMicros: 0 });
    };
  });
  const call = vi.fn(() => done);
  return { call, answer };
}

const spent = async (day = DAY) =>
  Number((await limiterRedis().get(`${env().REDIS_KEY_PREFIX}ai:spent:${day}`)) ?? 0);
const flag = async () =>
  (await db().select().from(featureFlags).where(eq(featureFlags.key, FLAG)))[0]?.enabled;
const setFlag = (enabled: boolean) =>
  db()
    .insert(featureFlags)
    .values({ key: FLAG, enabled, description: "AI help" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });
const audits = () =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, FLAG), eq(auditLogs.actorRole, "system")));
const jobs = () => db().select().from(outbox).where(eq(outbox.jobName, JOB));

beforeEach(async () => {
  vi.mocked(opsAlert).mockClear();
  const old = await limiterRedis().keys(`${env().REDIS_KEY_PREFIX}ai:*`);
  if (old.length > 0) await limiterRedis().del(...old);
  await db().delete(outbox).where(eq(outbox.jobName, JOB));
  await setFlag(true);
});
afterAll(() => db().delete(featureFlags).where(eq(featureFlags.key, FLAG)));

describe("[P3-02] the AI budget", () => {
  it("[P3-02] 20 parallel calls with room for 3: exactly 3 are sent", async () => {
    const call = vi.fn(ok());
    const results = await Promise.allSettled(
      (await customers(20)).map((c) => withAiBudget(c, roomFor(3), call, NOON)),
    );
    expect(call).toHaveBeenCalledTimes(3);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await spent()).toBe(3 * COST);
  });

  it("[P3-02] a timeout or unknown usage keeps the full cost; a reported one replaces it", async () => {
    const c = await customer();
    const timeout = () => Promise.reject(new Error("timeout"));
    await expect(withAiBudget(c, ROOMY, timeout, NOON)).rejects.toThrow("timeout");
    expect(await spent()).toBe(COST);
    await withAiBudget(c, ROOMY, ok(), NOON);
    await withAiBudget(c, ROOMY, ok(Number.NaN), NOON);
    expect(await spent()).toBe(3 * COST);
    await withAiBudget(c, ROOMY, ok(70), NOON);
    expect(await spent()).toBe(3 * COST + 70);
  });

  it("[P3-02] Redis down: the call is refused and nothing is sent", async () => {
    const call = vi.fn(ok());
    const c = await customer();
    const down = vi.spyOn(limiterRedis(), "eval").mockRejectedValue(new Error("down"));
    await expect(withAiBudget(c, ROOMY, call, NOON)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    down.mockRestore();
    expect(call).not.toHaveBeenCalled();
  });

  it("[P3-02] one running call per customer and 10 overall; a crashed call's slot frees after 15 s", async () => {
    const all = await customers(11);
    const [first, eleventh] = [all[0] as CustomerScope, all[10] as CustomerScope];
    const slow = hanging();
    const running = all.slice(0, 10).map((c) => withAiBudget(c, ROOMY, slow.call, NOON));
    await vi.waitFor(() => {
      expect(slow.call).toHaveBeenCalledTimes(10);
    });
    const call = vi.fn(ok(0));
    await expect(withAiBudget(first, ROOMY, call, later(14_999))).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    await expect(withAiBudget(eleventh, ROOMY, call, later(14_999))).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(call).not.toHaveBeenCalled();
    // The slots have expired: a new call runs, and the old one ending late doesn't free the new one's slot.
    const second = hanging();
    const next = withAiBudget(first, ROOMY, second.call, later(15_000));
    await vi.waitFor(() => {
      expect(second.call).toHaveBeenCalled();
    });
    slow.answer();
    await Promise.all(running);
    await expect(withAiBudget(first, ROOMY, call, later(15_001))).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    second.answer();
    await next;
    await withAiBudget(first, ROOMY, call, later(15_002));
    expect(call).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a winter day", "2026-12-05T23:59:59Z"],
    ["the 23-hour day", "2026-03-29T22:59:59Z"],
    ["the 25-hour day", "2026-10-25T23:59:59Z"],
  ])("[P3-02] %s: the 6th call is refused, the next UK day starts again", async (_, end) => {
    const c = await customer();
    const lastSecond = new Date(end);
    const call = vi.fn(ok(0));
    for (let i = 0; i < 5; i++) await withAiBudget(c, ROOMY, call, lastSecond);
    await expect(withAiBudget(c, ROOMY, call, lastSecond)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(call).toHaveBeenCalledTimes(5);
    await withAiBudget(c, ROOMY, call, new Date(lastSecond.getTime() + 1000));
    expect(call).toHaveBeenCalledTimes(6);
  });

  it("[P3-02] every key expires within 48 hours", async () => {
    const c = await customer();
    await withAiBudget(c, roomFor(1), ok(), NOON);
    await expect(withAiBudget(c, roomFor(1), ok(), NOON)).rejects.toThrow();
    const keys = await limiterRedis().keys(`${env().REDIS_KEY_PREFIX}ai:*`);
    expect(keys.length).toBeGreaterThanOrEqual(4);
    for (const k of keys) {
      const ttl = await limiterRedis().ttl(k);
      expect(ttl, k).toBeGreaterThan(0);
      expect(ttl, k).toBeLessThanOrEqual(48 * 60 * 60);
    }
  });
});

describe("[P3-02] reaching the daily cap", () => {
  /** Reaches the cap: the first call is sent, the second refused. */
  async function reachCap() {
    const [a, b] = (await customers(2)) as [CustomerScope, CustomerScope];
    await withAiBudget(a, roomFor(1), ok(), NOON);
    await expect(withAiBudget(b, roomFor(1), ok(), NOON)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    return b;
  }

  it("[P3-02] refuses the next call before the worker runs; then the flag is off, 1 audit row, 1 alert", async () => {
    const before = (await audits()).length;
    const refused = await reachCap();
    const call = vi.fn(ok());
    // The flag is still on and the cap is now higher: the latch alone refuses.
    await expect(withAiBudget(refused, ROOMY, call, NOON)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(await flag()).toBe(true);
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ scopeKind: "customer", payload: { data: { day: DAY } } });

    await Promise.all([switchOffAiHelp(DAY), switchOffAiHelp(DAY)]);
    expect(await flag()).toBe(false);
    expect((await audits()).slice(before)).toHaveLength(1);
    expect(opsAlert).toHaveBeenCalledExactlyOnceWith("ai.cap_reached", { day: DAY });

    // Turned back on the same day: a replayed job leaves it on, calls stay refused until midnight.
    await setFlag(true);
    await switchOffAiHelp(DAY);
    expect(await flag()).toBe(true);
    const lastSecond = new Date(`${DAY}T23:59:59Z`);
    await expect(withAiBudget(refused, ROOMY, call, lastSecond)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(call).not.toHaveBeenCalled();
    await withAiBudget(refused, ROOMY, call, new Date(lastSecond.getTime() + 1000));
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("[P3-02] a job sent with no latch changes nothing", async () => {
    const before = (await audits()).length;
    expect(await switchOffAiHelp(DAY)).toEqual({ day: DAY, handled: false });
    expect(await flag()).toBe(true);
    expect(await audits()).toHaveLength(before);
    expect(opsAlert).not.toHaveBeenCalled();
  });

  it("[P3-02] the flag already off: no audit row, still 1 alert", async () => {
    await reachCap();
    await setFlag(false);
    const before = (await audits()).length;
    await switchOffAiHelp(DAY);
    expect(await audits()).toHaveLength(before);
    expect(opsAlert).toHaveBeenCalledTimes(1);
  });

  it("[P3-02] a failed write leaves the job to the next refused call", async () => {
    vi.spyOn(outboxWriter, "writeOutbox").mockRejectedValueOnce(new Error("no database"));
    const refused = await reachCap();
    expect(await jobs()).toHaveLength(0);
    await expect(withAiBudget(refused, ROOMY, ok(), NOON)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(await jobs()).toHaveLength(1);
  });
});
