import { sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as liveRoute } from "@/app/api/health/live/route";
import { newId } from "@/lib/id";
import { mintAdminScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { opsSnapshot } from "@/server/db/schema";
import { env } from "@/server/env";
import { recordDemoSignInRun } from "@/server/jobs/demo-signin-run";
import {
  collectHealth,
  healthTick,
  monitorKey,
  SYNTHETIC_HEARTBEATS,
} from "@/server/jobs/health-monitor";
import { createAlerter, deliverAlertEmail } from "@/server/ops/alerts";
import {
  checkReady,
  liveResponse,
  readyResponse,
  workerResponse,
  type ReadyReport,
  type ReadySeen,
} from "@/server/ops/ready";
import { recordHeartbeat } from "@/server/repos/jobs";
import { readOpsSnapshot } from "@/server/repos/ops";
import { limiterRedis, ratelimitRedis } from "@/server/security/rate-limit";
import { testEmail } from "../fixtures/auth";
import { makeAdmin, makeUser } from "../fixtures/factories";
import { latestEmailTo } from "../support/mailpit";

/** P0-13 AC2: health states (live / ready / worker) and the health monitor. */
const dead = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  enableOfflineQueue: false,
  retryStrategy: () => null,
});
const TOKEN = "t".repeat(40);

// KI-241: the first probe in a fresh worker opens its Postgres and Redis connections inside the 1.5 s probe
// deadline; under the full parallel run that cold start can pass 1.5 s. These tests check the ready logic, not
// connect latency, so the connections are opened once first.
beforeAll(async () => {
  await checkReady();
});

afterAll(() => {
  dead.disconnect();
});

beforeEach(async () => {
  await limiterRedis().del(monitorKey());
});

const req = (headers: Record<string, string> = {}): Request =>
  new Request("http://localhost:3000/api/health/ready", { headers });

describe("[P0-13] AC2: health endpoints", () => {
  it("live: 200 with a constant body and nothing about the internals", async () => {
    const res = liveResponse();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("[P5-14] live: names the running release for the deploy's check, and sends no header without one", () => {
    expect(liveResponse("0123abc").headers.get("x-app-release")).toBe("0123abc");
    expect(liveResponse(undefined).headers.has("x-app-release")).toBe(false);
  });

  it("[P5-14] live: the route takes the release from APP_RELEASE", () => {
    const vars = env();
    const before = vars.APP_RELEASE;
    try {
      vars.APP_RELEASE = "0123abc";
      expect(liveRoute().headers.get("x-app-release")).toBe("0123abc");
    } finally {
      vars.APP_RELEASE = before;
    }
  });

  it("ready: 200 when Postgres and redis-queue answer, even with the worker down", async () => {
    const report = await checkReady();
    expect(report).toMatchObject({ ok: true, workerOk: false });
    const res = await readyResponse(req(), () => Promise.resolve(report));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("ready: Redis stopped → 503, status only without the token", async () => {
    const report = await checkReady({ redis: () => dead });
    expect(report.ok).toBe(false);
    expect(report.checks.redis.ok).toBe(false);
    const res = await readyResponse(req(), () => Promise.resolve(report));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "fail" });
  });

  it("[P0-13] ready: the shared limiter's own `ratelimit` connection down → 503 (KI-238: auth fails closed on it)", async () => {
    const report = await checkReady({ ratelimit: () => dead });
    expect(report).toMatchObject({
      ok: false,
      checks: { redis: { ok: true }, ratelimit: { ok: false } },
    });
    expect((await readyResponse(req(), () => Promise.resolve(report))).status).toBe(503);
  });

  it("[P0-13] ready: a ready replica has its `ratelimit` connection open, so the first auth request doesn't open it (KI-238)", async () => {
    const report = await checkReady();
    expect(report.checks.ratelimit.ok).toBe(true);
    expect(ratelimitRedis().status).toBe("ready");
  });

  // KI-292: Caddy took both replicas out while redis-queue restarted, so every page waited 10 s for a 503, also the
  // public ones whose limits fail open (SECURITY §6).
  describe("[P5-12] ready?for=caddy: in rotation once the replica was ready, whatever redis-queue does later", () => {
    const caddy = (): Request => new Request("http://web-1:3000/api/health/ready?for=caddy");
    const ask = async (request: Request, r: ReadyReport, seen: ReadySeen): Promise<number> =>
      (await readyResponse(request, () => Promise.resolve(r), TOKEN, seen)).status;

    it("[P5-12] a replica that was never ready stays out (KI-238), then joins and stays in without redis-queue", async () => {
      const up = await checkReady();
      const queueAway = await checkReady({ redis: () => dead, ratelimit: () => dead });
      expect(queueAway).toMatchObject({ ok: false, checks: { db: { ok: true } } });
      const seen: ReadySeen = { ready: false };
      expect(await ask(caddy(), queueAway, seen)).toBe(503);
      expect(await ask(caddy(), up, seen)).toBe(200);
      expect(await ask(caddy(), queueAway, seen)).toBe(200);
      // Everyone else (deploys, UptimeRobot) still hears about the outage.
      expect(await ask(req(), queueAway, seen)).toBe(503);
      expect(
        await ask(new Request("http://web-1:3000/api/health/ready?for=other"), queueAway, seen),
      ).toBe(503);
    });

    it("[P5-12] a deploy's own check counts as having been ready", async () => {
      const seen: ReadySeen = { ready: false };
      expect(await ask(req(), await checkReady(), seen)).toBe(200);
      expect(await ask(caddy(), await checkReady({ redis: () => dead }), seen)).toBe(200);
    });

    it("[P5-12] the database away → 503 for Caddy too", async () => {
      const dbAway = await checkReady({ db: () => Promise.reject(new Error("ECONNREFUSED")) });
      expect(await ask(caddy(), dbAway, { ready: true })).toBe(503);
    });

    it("[P5-12] the body is the status only, and says what the status code says", async () => {
      const queueAway = await checkReady({ redis: () => dead });
      const res = await readyResponse(caddy(), () => Promise.resolve(queueAway), TOKEN, {
        ready: true,
      });
      expect(await res.json()).toEqual({ status: "ok" });
    });
  });

  it("ready: database unreachable → 503", async () => {
    const report = await checkReady({ db: () => Promise.reject(new Error("ECONNREFUSED")) });
    expect(report).toMatchObject({ ok: false, checks: { db: { ok: false }, redis: { ok: true } } });
  });

  it("detail needs the exact health token; a wrong or absent token gets the status only", async () => {
    const report = await checkReady({ redis: () => dead });
    const ask = async (
      headers: Record<string, string>,
      token: string | undefined,
    ): Promise<unknown> =>
      (
        await readyResponse(req(headers), () => Promise.resolve(report), token)
      ).json() as Promise<unknown>;
    expect(await ask({ authorization: `Bearer ${TOKEN}` }, TOKEN)).toMatchObject({
      status: "fail",
      checks: { redis: { ok: false }, db: { ok: true }, worker: { ok: false, ageSec: null } },
    });
    expect(await ask({ authorization: `Bearer ${TOKEN}x` }, TOKEN)).toEqual({ status: "fail" });
    expect(await ask({}, TOKEN)).toEqual({ status: "fail" });
    expect(await ask({ "x-health-token": TOKEN }, TOKEN)).toEqual({ status: "fail" }); // only the Bearer header
    // No HEALTH_TOKEN configured: nobody gets detail, whatever they send.
    expect(await ask({ authorization: "Bearer " }, undefined)).toEqual({ status: "fail" });
  });

  it("worker: 503 until the monitor has ticked, 200 after, 503 again once its mark is 3 min old", async () => {
    expect((await workerResponse(() => checkReady())).status).toBe(503);
    await limiterRedis().set(monitorKey(), new Date().toISOString(), "PX", 60_000);
    expect((await workerResponse(() => checkReady())).status).toBe(200);
    const old = new Date(Date.now() - 181_000).toISOString();
    await limiterRedis().set(monitorKey(), old, "PX", 60_000);
    expect(await (await workerResponse(() => checkReady())).json()).toEqual({ status: "fail" });
  });
});

describe("[P0-13] AC2: the health monitor", () => {
  it("Redis stopped: the tick still runs and emails both developers (health.redis)", async () => {
    const to = [testEmail("health-dev-a"), testEmail("health-dev-b")];
    const alerter = createAlerter({
      redis: () => dead,
      send: (a) => deliverAlertEmail(a, { to }),
    });
    const { snapshot, raised } = await healthTick({ redis: () => dead, alerter });
    expect(snapshot.redis.ok).toBe(false);
    expect(snapshot.db.ok).toBe(true);
    expect(raised).toContainEqual({ kind: "health.redis", result: "sent" });
    for (const address of to) {
      const mail = await latestEmailTo(address, { subject: "health.redis" });
      expect(mail.subject).toBe("[Moz test] ops alert: health.redis");
    }
  });

  it("a healthy tick stores the snapshot (admin owner reads it; other admin roles see nothing) and marks the worker alive", async () => {
    const sent: string[] = [];
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: async (a) => {
        sent.push(a.kind);
      },
    });
    const { snapshot } = await healthTick({ alerter });
    expect(snapshot).toMatchObject({ db: { ok: true }, redis: { ok: true } });
    expect(snapshot.queues.map((q) => q.name)).toContain("email");
    expect(snapshot.disk.usedPct).toBeGreaterThan(0);
    expect(await limiterRedis().get(monitorKey())).toBe(snapshot.takenAt);

    const [row] = await db().select().from(opsSnapshot);
    expect(row?.takenAt.toISOString()).toBe(snapshot.takenAt);

    const owner = await makeUser();
    await makeAdmin(owner.id, "owner");
    const support = await makeUser();
    await makeAdmin(support.id, "support");
    const read = await readOpsSnapshot(mintAdminScope({ userId: owner.id, role: "owner" }));
    expect(read?.data).toMatchObject({ takenAt: snapshot.takenAt });
    expect(
      await readOpsSnapshot(mintAdminScope({ userId: support.id, role: "support" })),
    ).toBeNull();
  });
});

describe("[P0-15] D2: the health monitor reads the backup measurements and the archive-off lever", () => {
  it("[P0-15] base backup, storage bytes, key expiry and the lever reach the snapshot", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "moz-lever-"));
    const lever = path.join(dir, "archive-off");
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: () => Promise.resolve(),
    });
    try {
      await db().execute(sql`SELECT public.record_backup_heartbeat('backup:base')`);
      await db().execute(sql`SELECT public.record_backup_metric('backup:storage', 1500000000)`);
      await db().execute(sql`SELECT public.record_backup_metric('backup:key-expiry', 1893456000)`);

      const off = (await healthTick({ alerter, archiveOffFile: lever })).snapshot.backups;
      expect(off.archiveOff).toBe(false);
      expect(off.lastBaseAt).not.toBeNull();
      expect(off.storageBytes).toBe(1_500_000_000);
      expect(off.storageBudgetBytes).toBe(2_000_000_000); // APP_ENV=test → the staging share
      expect(off.keyExpiresAt).toBe("2030-01-01T00:00:00.000Z");

      writeFileSync(lever, "");
      const on = (await healthTick({ alerter, archiveOffFile: lever })).snapshot.backups;
      expect(on.archiveOff).toBe(true);

      // A lever that can't be read (here ENOTDIR) counts as set: while archiving is skipped the archive looks fresh, so
      // nothing else would alert.
      const unreadable = path.join(lever, "archive-off");
      const unknown = (await healthTick({ alerter, archiveOffFile: unreadable })).snapshot.backups;
      expect(unknown.archiveOff).toBe(true);

      // A key without expiry is recorded as 0 and reads as "never expires".
      await db().execute(sql`SELECT public.record_backup_metric('backup:key-expiry', 0)`);
      expect(
        (await healthTick({ alerter, archiveOffFile: lever })).snapshot.backups.keyExpiresAt,
      ).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'backup:%'`);
    }
  });
});

describe("[P0-15] C1b: the health monitor reads the origin firewall's heartbeats", () => {
  it("[P0-15] host:origin-firewall and -failed reach the snapshot (off unless ORIGIN_FIREWALL_ENABLED)", async () => {
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: () => Promise.resolve(),
    });
    try {
      const none = (await healthTick({ alerter })).snapshot.originFirewall;
      expect(none).toEqual({
        enabled: false,
        lastOkAt: null,
        lastFailedAt: null,
      });
      await db().execute(sql`SELECT public.record_host_heartbeat('host:origin-firewall')`);
      // The retired origin certificate's expiry (0019): the installed moz-deploy may still record it; nothing reads it.
      await db().execute(
        sql`SELECT public.record_host_metric('host:origin-cert-expiry', 2267767560)`,
      );
      await db().execute(sql`SELECT public.record_host_heartbeat('host:origin-firewall-failed')`);
      const { snapshot, raised } = await healthTick({ alerter });
      expect(snapshot.originFirewall.enabled).toBe(false);
      expect(snapshot.originFirewall.lastOkAt).not.toBeNull();
      expect(snapshot.originFirewall.lastFailedAt).not.toBeNull();
      expect(Object.keys(snapshot.originFirewall)).toEqual(Object.keys(none));
      // Not enabled in the test env: a failure heartbeat raises nothing.
      expect(raised.map((a) => a.kind)).not.toContain("health.origin_firewall");
    } finally {
      await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'host:%'`);
    }
  });
});

describe("[P5-12] step D: the health monitor reads the synthetic checks' heartbeats", () => {
  it("[P5-12] synthetic:check and -failed reach the snapshot (off unless SYNTHETIC_ENABLED)", async () => {
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: () => Promise.resolve(),
    });
    try {
      expect((await healthTick({ alerter })).snapshot.synthetic).toEqual({
        enabled: false,
        lastOkAt: null,
        lastFailedAt: null,
      });
      await recordHeartbeat(systemScope("synthetic heartbeat test"), SYNTHETIC_HEARTBEATS.ok, 1234);
      await recordHeartbeat(
        systemScope("synthetic heartbeat test"),
        SYNTHETIC_HEARTBEATS.failed,
        0,
      );
      const { snapshot, raised } = await healthTick({ alerter });
      expect(snapshot.synthetic.enabled).toBe(false);
      expect(snapshot.synthetic.lastOkAt).not.toBeNull();
      expect(snapshot.synthetic.lastFailedAt).not.toBeNull();
      // Not enabled in the test env: a failure heartbeat raises nothing.
      expect(raised.map((a) => a.kind)).not.toContain("health.synthetic");
    } finally {
      await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'synthetic:%'`);
    }
  });
});

describe("[P0-15] the health monitor reads the demo sign-in check's heartbeats", () => {
  it("[W6] a failed run raises health.demo_signin, a later pass clears it; the row holds a name and a duration only", async () => {
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: () => Promise.resolve(),
    });
    try {
      expect((await healthTick({ alerter })).snapshot.demoSignIn).toEqual({
        lastOkAt: null,
        lastFailedAt: null,
      });
      await recordDemoSignInRun({ ok: false, ms: 1234.6 });
      const bad = await healthTick({ alerter });
      expect(bad.snapshot.demoSignIn.lastFailedAt).not.toBeNull();
      expect(bad.raised.map((a) => a.kind)).toContain("health.demo_signin");
      const rows = await db().execute(
        sql`SELECT name, value::float8 AS value FROM job_heartbeats WHERE name LIKE 'demo:%'`,
      );
      expect([...rows]).toEqual([{ name: "demo:signin-check-failed", value: 1235 }]);
      await recordDemoSignInRun({ ok: true, ms: 900 });
      const good = await healthTick({ alerter });
      expect(good.snapshot.demoSignIn.lastOkAt).not.toBeNull();
      expect(good.raised.map((a) => a.kind)).not.toContain("health.demo_signin");
    } finally {
      await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'demo:%'`);
    }
  });
});

describe("[P2-16] the health monitor reads redis-queue's memory (health.redis_memory, FOLLOWUPS 40)", () => {
  it("the snapshot carries used_memory and maxmemory from INFO memory (the limiter's own connection)", async () => {
    const { redis } = await collectHealth();
    expect(redis.ok).toBe(true);
    expect(redis.usedMemoryBytes).toBeGreaterThan(0);
    // The dev stack sets 256mb (infra/docker-compose.dev.yml); a CI service may run without a limit (0).
    expect(redis.maxMemoryBytes).toEqual(expect.any(Number));
  });
});
