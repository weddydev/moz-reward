import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { sendStaffLockoutEmail } from "@/server/auth/lockout-email";
import { env } from "@/server/env";
import { openEnvelope } from "@/server/jobs/envelope";
import { getQueue } from "@/server/jobs/queues";
import { jobDef } from "@/server/jobs/registry";
import {
  ALERT_KINDS,
  type DeliveredAlert,
  alertRecipients,
  createAlerter,
  LOCAL_ALERT_EMAIL,
  deliverAlertEmail,
  enqueueAlert,
  LOCKOUT_EMAILS_PER_DAY,
  LOCKOUT_EMAILS_PER_DAY_TOTAL,
  lockoutEmailAllowed,
  renderAlert,
} from "@/server/ops/alerts";
import { limiterRedis } from "@/server/security/rate-limit";
import { testEmail } from "../fixtures/auth";
import { makeAdmin, makeUser } from "../fixtures/factories";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

/**
 * P0-13 C-22 / C-31: security and ops alerts reach both developers, deduplicated per kind (one email per
 * 5-minute window, later events counted and reported once), even when Redis is down; the staff-lockout
 * email has a per-user daily cap.
 */
const dead = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  enableOfflineQueue: false,
  retryStrategy: () => null,
});

afterAll(() => {
  dead.disconnect();
});

function capture(): { sent: DeliveredAlert[]; send: (a: DeliveredAlert) => Promise<void> } {
  const sent: DeliveredAlert[] = [];
  return {
    sent,
    send: async (a) => {
      sent.push(a);
    },
  };
}

describe("[P0-13] C-22: alerts are deduplicated per kind with a count", () => {
  it("first event sends, the next five in the window are counted, the flush reports them once", async () => {
    const box = capture();
    // A unique prefix per test keeps windows from other tests (same worker) apart.
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 300,
      keyPrefix: `t-${newId()}`,
    });
    expect(
      await alerter.raise({ kind: "auth.lockout", category: "security", detail: { n: 1 } }),
    ).toBe("sent");
    for (let i = 0; i < 5; i++) {
      expect(
        await alerter.raise({ kind: "auth.lockout", category: "security", detail: { n: i } }),
      ).toBe("suppressed");
    }
    // Another kind has its own window.
    expect(await alerter.raise({ kind: "outbox.stale", category: "ops", detail: {} })).toBe("sent");
    expect(box.sent.map((a) => [a.kind, a.suppressed])).toEqual([
      ["auth.lockout", 0],
      ["outbox.stale", 0],
    ]);
    expect(await alerter.flush()).toBe(0); // window still open: nothing to report yet
    await new Promise((r) => setTimeout(r, 400));
    expect(await alerter.flush()).toBe(1);
    expect(box.sent.at(-1)).toMatchObject({ kind: "auth.lockout", suppressed: 5, summary: true });
    expect(await alerter.flush()).toBe(0); // reported once
    // The next event opens a new window and sends at once.
    expect(await alerter.raise({ kind: "auth.lockout", category: "security", detail: {} })).toBe(
      "sent",
    );
  });

  it("a spray of 200 events sends one email (the inboxes and the email quota are safe)", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      keyPrefix: `t-${newId()}`,
    });
    const results = await Promise.all(
      Array.from({ length: 200 }, () =>
        alerter.raise({ kind: "auth.lockout", category: "security", detail: {} }),
      ),
    );
    expect(results.filter((r) => r === "sent")).toHaveLength(1);
    expect(box.sent).toHaveLength(1);
  });

  it("Redis down: dedup falls back to this process's memory, so the alert still goes out once", async () => {
    const box = capture();
    const alerter = createAlerter({ redis: () => dead, send: box.send, windowMs: 300 });
    expect(await alerter.raise({ kind: "health.redis", category: "ops", detail: {} })).toBe("sent");
    expect(await alerter.raise({ kind: "health.redis", category: "ops", detail: {} })).toBe(
      "suppressed",
    );
    await new Promise((r) => setTimeout(r, 400));
    expect(await alerter.flush()).toBe(1);
    expect(box.sent.map((a) => a.suppressed)).toEqual([0, 1]);
  });

  it("a failed delivery is reported as failed and does not open the window (the next event retries)", async () => {
    let calls = 0;
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: async () => {
        calls++;
        if (calls === 1) throw new Error("provider down");
      },
    });
    expect(await alerter.raise({ kind: "outbox.lost", category: "ops", detail: {} })).toBe(
      "failed",
    );
    expect(await alerter.raise({ kind: "outbox.lost", category: "ops", detail: {} })).toBe("sent");
  });
});

describe("[P0-13] security review HIGH-2: alert email has a hard budget", () => {
  it("a kind that keeps firing gets longer windows: 1×, then 6×, then 12× the base window", async () => {
    // No wall-clock sleeps (FOLLOWUPS, 22 Nov: a busy gate overran a 1,200 ms window): the base window is a
    // minute, so nothing expires on its own here; each window's length is read from Redis (PTTL), and a window
    // is closed by deleting its key, which is all its expiry does.
    const box = capture();
    const base = 60_000;
    const keyPrefix = `t-${newId()}`;
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: base,
      keyPrefix,
    });
    const openKey = `${env().REDIS_KEY_PREFIX}alert:${keyPrefix}:open:auth.lockout`;
    const raise = () => alerter.raise({ kind: "auth.lockout", category: "security", detail: {} });
    const windowLeft = () => limiterRedis().pttl(openKey);
    /** The open window is `factor` × the base (10 s of slack for a slow run, far below the 5× gap). */
    const expectWindow = async (factor: number) => {
      const left = await windowLeft();
      expect(left, `window should be ${factor}× the base`).toBeLessThanOrEqual(base * factor);
      expect(left, `window should be ${factor}× the base`).toBeGreaterThan(base * factor - 10_000);
    };
    const closeWindow = () => limiterRedis().del(openKey);

    expect(await raise()).toBe("sent");
    await expectWindow(1);
    expect(await raise()).toBe("suppressed"); // inside window 1
    await closeWindow();
    expect(await raise()).toBe("sent");
    await expectWindow(6);
    expect(await raise()).toBe("suppressed"); // inside window 2
    await closeWindow();
    expect(await raise()).toBe("sent");
    await expectWindow(12);
    expect(await raise()).toBe("suppressed"); // inside window 3
    await closeWindow();
    expect(await raise()).toBe("sent"); // the streak stays at 12×
    await expectWindow(12);
    expect(box.sent).toHaveLength(4);
    await limiterRedis().del(openKey, openKey.replace(":open:", ":streak:"));
  });

  it("worst case: every kind firing all day: each pool sends at most its ceiling + one notice", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 1,
      dailyCeiling: 5,
      perKindCeiling: 4,
      keyPrefix: `t-${newId()}`,
    });
    for (let round = 0; round < 4; round++) {
      for (const kind of ALERT_KINDS) {
        await alerter.raise({ kind, category: "ops", detail: {} });
      }
      await new Promise((r) => setTimeout(r, 20));
      await alerter.flush();
    }
    expect(box.sent).toHaveLength(12); // 5 + notice (health/quota pool) + 5 + notice (everything else)
    // One notice per pool (the loop also raises `alert.ceiling` itself as an ordinary alert once).
    expect(box.sent.filter((a) => a.kind === "alert.ceiling" && "pool" in a.detail)).toHaveLength(
      2,
    );
  });

  it("[P5-14] refused sign-ins, which any visitor can cause, take one place a day in the pool", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 1,
      keyPrefix: `t-${newId()}`,
    });
    const raise = async (kind: "signin.refusals" | "error.unexpected") => {
      await alerter.raise({ kind, category: "ops", detail: {} });
      await new Promise((r) => setTimeout(r, 20));
    };
    for (let i = 0; i < 6; i++) await raise("signin.refusals");
    for (let i = 0; i < 4; i++) await raise("error.unexpected");
    expect(box.sent.filter((a) => a.kind === "signin.refusals")).toHaveLength(1);
    expect(box.sent.filter((a) => a.kind === "error.unexpected")).toHaveLength(4);
  });

  it("one noisy kind can't silence the others: per-kind cap, and health alerts have their own pool", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 1,
      keyPrefix: `t-${newId()}`,
    });
    for (let i = 0; i < 30; i++) {
      await alerter.raise({ kind: "auth.lockout", category: "security", detail: {} });
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(box.sent.filter((a) => a.kind === "auth.lockout")).toHaveLength(4);
    expect(await alerter.raise({ kind: "error.unexpected", category: "ops", detail: {} })).toBe(
      "sent",
    );
    expect(await alerter.raise({ kind: "health.db", category: "ops", detail: {} })).toBe("sent");
  });

  it("a failed send doesn't use up the budget", async () => {
    let fail = true;
    const sent: string[] = [];
    const alerter = createAlerter({
      redis: limiterRedis,
      windowMs: 1,
      dailyCeiling: 1,
      keyPrefix: `t-${newId()}`,
      send: async (a) => {
        if (fail) throw new Error("provider down");
        sent.push(a.kind);
      },
    });
    expect(await alerter.raise({ kind: "health.disk", category: "ops", detail: {} })).toBe(
      "failed",
    );
    fail = false;
    expect(await alerter.raise({ kind: "health.disk", category: "ops", detail: {} })).toBe("sent");
    expect(sent).toEqual(["health.disk"]);
  });

  it("the ceilings also hold with Redis down (process memory)", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: () => dead,
      send: box.send,
      windowMs: 1,
      dailyCeiling: 3,
    });
    for (const kind of ALERT_KINDS) await alerter.raise({ kind, category: "ops", detail: {} });
    expect(box.sent.map((a) => a.kind)).toEqual([
      "auth.lockout",
      "outbox.stale",
      "outbox.lost",
      "alert.ceiling",
      "health.db",
      "health.redis",
      "health.scheduler",
      "alert.ceiling",
    ]);
  });
});

describe("[P0-13] C-22: delivery to both developers", () => {
  it("the alert email goes to every ALERT_EMAILS address, with ids and counts only (no PII)", async () => {
    const to = [testEmail("alert-dev-a"), testEmail("alert-dev-b")];
    await deliverAlertEmail(
      {
        kind: "auth.lockout",
        category: "security",
        suppressed: 3,
        summary: false,
        at: new Date("2026-11-10T12:00:00Z"),
        detail: { account: "a1b2c3", ipHash: "f00d", note: "contact jane@example.com" },
      },
      { to },
    );
    // Both mailboxes polled at once: one after the other could spend two poll windows in one test (P3-C close).
    const mails = await Promise.all(to.map((address) => latestEmailTo(address)));
    for (const mail of mails) {
      expect(mail.subject).toBe("[Moz test] security alert: auth.lockout (+3 more)");
      expect(mail.text).toContain("a1b2c3");
      expect(mail.text).toContain("10 Nov 2026, 12:00");
      expect(mail.text).not.toContain("jane@example.com");
      expect(mail.text).toContain("/admin/system");
    }
  });

  it("the web path enqueues a system job email:ops-alert whose payload validates", async () => {
    const id = await enqueueAlert({
      kind: "auth.lockout",
      category: "security",
      suppressed: 0,
      summary: false,
      at: new Date(),
      detail: { account: "abc" },
    });
    const job = await getQueue("email").getJob(id);
    expect(job?.name).toBe("ops-alert");
    const def = jobDef("email", "ops-alert");
    expect(def?.runAs).toBe("system");
    if (!def) throw new Error("no def");
    expect(openEnvelope(def, job?.data)).toMatchObject({
      kind: "ok",
      data: { kind: "auth.lockout", category: "security", suppressed: 0 },
    });
    await job?.remove();
  });

  it("ALERT_EMAILS has a local default so local/test alerts land in Mailpit", () => {
    expect(env().ALERT_EMAILS).toEqual([]);
    expect(alertRecipients()).toEqual([LOCAL_ALERT_EMAIL]);
  });
});

describe("[P0-13] C-31: the staff-lockout email has a per-user daily cap", () => {
  it(`sends at most ${String(LOCKOUT_EMAILS_PER_DAY)} lockout emails per account per day`, async () => {
    const user = await makeUser({
      email: testEmail("lockout-cap"),
      password: "x-not-used-x-not-used",
    });
    await makeAdmin(user.id, "owner");
    for (let i = 0; i < LOCKOUT_EMAILS_PER_DAY + 2; i++) {
      await sendStaffLockoutEmail(user.id, "password");
    }
    await latestEmailTo(user.email);
    expect(await countEmailsTo(user.email)).toBe(LOCKOUT_EMAILS_PER_DAY);
  });
});

describe("[P0-13] security review HIGH-2: lockout emails have a global daily cap too", () => {
  it(`at most ${String(LOCKOUT_EMAILS_PER_DAY_TOTAL)} lockout emails a day across all accounts`, async () => {
    const day = `test-${newId()}`;
    let allowed = 0;
    for (let i = 0; i < LOCKOUT_EMAILS_PER_DAY_TOTAL + 10; i++) {
      if (await lockoutEmailAllowed(newId(), day)) allowed++;
    }
    expect(allowed).toBe(LOCKOUT_EMAILS_PER_DAY_TOTAL);
  });
});

describe("[P4-08] C-101 + S1: fraud.flag alerts and the daily ceiling", () => {
  const pause = () => new Promise((r) => setTimeout(r, 5));

  it("[P4-08] past the ceiling a high-severity (urgent) flag still goes out; others are held back and counted in the next day's digest", async () => {
    const box = capture();
    let t = Date.parse("2026-12-11T12:00:00Z");
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 1,
      dailyCeiling: 2,
      perKindCeiling: 10,
      keyPrefix: `t-${newId()}`,
      now: () => t,
    });
    expect(await alerter.raise({ kind: "outbox.stale", category: "ops", detail: {} })).toBe("sent");
    expect(await alerter.raise({ kind: "outbox.lost", category: "ops", detail: {} })).toBe("sent");
    // The pool is full: the next one becomes the single ceiling notice; a medium flag is held back.
    expect(await alerter.raise({ kind: "codes.exhausted", category: "ops", detail: {} })).toBe(
      "suppressed",
    );
    const medium = { flagId: newId(), rule: "customer_daily_awards", severity: "medium" };
    expect(await alerter.raise({ kind: "fraud.flag", category: "ops", detail: medium })).toBe(
      "suppressed",
    );
    await pause();
    const high = { flagId: newId(), rule: "award_to_team_member", severity: "high" };
    expect(
      await alerter.raise({ kind: "fraud.flag", category: "ops", detail: high, urgent: true }),
    ).toBe("sent");
    expect(box.sent.map((a) => [a.kind, a.detail])).toEqual([
      ["outbox.stale", {}],
      ["outbox.lost", {}],
      ["alert.ceiling", { ceiling: 2, pool: "other", firstHeldBack: "codes.exhausted" }],
      ["fraud.flag", high],
    ]);
    // The next UK day's first flush reports what the ceiling held back the day before (2: the notice's trigger
    // and the medium flag), once.
    t += 24 * 60 * 60 * 1000;
    await alerter.flush();
    expect(box.sent.at(-1)).toMatchObject({
      kind: "alert.ceiling",
      summary: true,
      detail: { pool: "other", day: "2026-12-11", heldBackByCeiling: 2 },
    });
    const count = box.sent.length;
    await alerter.flush();
    expect(box.sent).toHaveLength(count);
  });

  it("[P4-08] an urgent flag batched inside an open window is reported at the flush even past the ceiling", async () => {
    const box = capture();
    const alerter = createAlerter({
      redis: limiterRedis,
      send: box.send,
      windowMs: 300,
      dailyCeiling: 1,
      perKindCeiling: 10,
      keyPrefix: `t-${newId()}`,
    });
    const detail = (severity: string) => ({ flagId: newId(), rule: "x", severity });
    expect(
      await alerter.raise({ kind: "fraud.flag", category: "ops", detail: detail("low") }),
    ).toBe("sent");
    // Inside the window: batched (counted), one of them urgent.
    await alerter.raise({ kind: "fraud.flag", category: "ops", detail: detail("low") });
    await alerter.raise({
      kind: "fraud.flag",
      category: "ops",
      detail: detail("high"),
      urgent: true,
    });
    await new Promise((r) => setTimeout(r, 400));
    await alerter.flush();
    expect(box.sent.at(-1)).toMatchObject({
      kind: "fraud.flag",
      summary: true,
      suppressed: 2,
      detail: { urgent: 1 },
    });
  });

  it("[P4-08] a high-severity flag is named in the subject line; the body carries ids only", () => {
    const at = new Date("2026-12-11T12:00:00Z");
    const flagId = newId();
    const high = renderAlert({
      kind: "fraud.flag",
      category: "ops",
      detail: { flagId, rule: "award_to_team_member", severity: "high" },
      suppressed: 0,
      summary: false,
      at,
    });
    expect(high.subject).toMatch(/HIGH severity/);
    expect(high.lines.join("\n")).toContain(flagId);
    const low = renderAlert({
      kind: "fraud.flag",
      category: "ops",
      detail: { flagId, rule: "device_signal_cap", severity: "low" },
      suppressed: 0,
      summary: false,
      at,
    });
    expect(low.subject).not.toMatch(/HIGH/);
    const batch = renderAlert({
      kind: "fraud.flag",
      category: "ops",
      detail: { urgent: 2 },
      suppressed: 5,
      summary: true,
      at,
    });
    expect(batch.subject).toMatch(/HIGH severity/);
  });
});
