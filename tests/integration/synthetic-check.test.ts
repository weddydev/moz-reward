import { and, desc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { newId } from "@/lib/id";
import { defineAction } from "@/server/actionTemplate";
import { resetAuthForTests } from "@/server/auth/auth";
import { sessionFromHeaders } from "@/server/auth/session";
import { SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { closeDbPools, type DbProcess, setDbProcess, testOwnerDb as db } from "@/server/db/client";
import { auditLogs, jobHeartbeats, users } from "@/server/db/schema";
import { SYNTHETIC_HEARTBEATS } from "@/server/jobs/health-monitor";
import { ensureSyntheticAccount } from "@/server/testing/synthetic";
import {
  countSyntheticSessions,
  deleteSyntheticSessions,
  mintSyntheticSession,
  recordSyntheticRun,
  syntheticAccountProblem,
} from "../../scripts/lib/synthetic-session";
import { ageUserSessions, makeShop, makeUser } from "../fixtures/factories";

/**
 * P5-12 step D (DECISIONS "P5-12 step D"; design check M1, M2, M4): the synthetic checks' session. The minted cookie
 * is a real customer session for the sealed account only; a tampered account is refused before anything is minted;
 * each run leaves a heartbeat and one audit row with counts only.
 */
beforeEach(async () => {
  await ensureSyntheticAccount();
  await deleteSyntheticSessions();
});

const headersWith = (cookie: string): Headers => new Headers({ cookie });

describe("[P5-12] synthetic session (scripts/lib/synthetic-session.ts)", () => {
  it("[P5-14] W3: is minted and accepted while the site is private", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    vi.stubEnv("ACCESS_ALLOWLIST", "nobody@test.moz.invalid");
    onTestFinished(() => void vi.unstubAllEnvs());
    const s = await mintSyntheticSession();
    const session = await sessionFromHeaders(headersWith(`${s.cookieName}=${s.cookie}`));
    expect(session?.user.id).toBe(SYNTHETIC_USER_ID);
  });

  it("[P5-12] mints one customer session the app accepts, expiring in 15 minutes; a new run replaces it", async () => {
    const before = Date.now();
    const s = await mintSyntheticSession();
    // As minted. Better Auth's first read moves it to 30 days (KI-329): the app's own 15-minute limit is what holds.
    const [row] = await db().execute<{ expires_at: string }>(
      sql`SELECT expires_at FROM sessions WHERE user_id = ${SYNTHETIC_USER_ID}`,
    );
    const expires = new Date(row?.expires_at ?? 0).getTime();
    expect(expires - before).toBeLessThanOrEqual(15 * 60_000 + 5_000);
    expect(expires - before).toBeGreaterThan(14 * 60_000);
    const session = await sessionFromHeaders(headersWith(`${s.cookieName}=${s.cookie}`));
    expect(session?.user.id).toBe(SYNTHETIC_USER_ID);
    const again = await mintSyntheticSession();
    expect(await countSyntheticSessions()).toBe(1);
    expect(await sessionFromHeaders(headersWith(`${s.cookieName}=${s.cookie}`))).toBeNull();
    expect(
      (await sessionFromHeaders(headersWith(`${again.cookieName}=${again.cookie}`)))?.user.id,
    ).toBe(SYNTHETIC_USER_ID);
    expect(await deleteSyntheticSessions()).toBe(1);
    expect(await countSyntheticSessions()).toBe(0);
  });

  it("[P5-12] 15 minutes after it started the app refuses it, though Better Auth has moved its expiry to 30 days", async () => {
    const s = await mintSyntheticSession();
    const h = headersWith(`${s.cookieName}=${s.cookie}`);
    expect((await sessionFromHeaders(h))?.user.id).toBe(SYNTHETIC_USER_ID);
    await ageUserSessions(SYNTHETIC_USER_ID, {
      createdAgoMs: 15 * 60_000 + 1_000,
      expiresInMs: 30 * 86_400_000,
    });
    expect(await sessionFromHeaders(h)).toBeNull();
  });

  it("[P5-12] past 15 minutes Better Auth's own endpoints refuse it too (security review M1); sign-out still works", async () => {
    const origin = process.env.APP_URL ?? "http://localhost:3000";
    const s = await mintSyntheticSession();
    const cookie = `${s.cookieName}=${s.cookie}`;
    const call = (method: "GET" | "POST", path: string, body?: unknown) =>
      (method === "GET" ? authRoute.GET : authRoute.POST)(
        new Request(`${origin}/api/auth${path}`, {
          method,
          headers: { cookie, origin, "content-type": "application/json" },
          body: body === undefined ? null : JSON.stringify(body),
        }),
      );
    // Fresh: Better Auth serves it as any customer's session.
    expect((await call("GET", "/get-session")).status).toBe(200);
    await ageUserSessions(SYNTHETIC_USER_ID, {
      createdAgoMs: 15 * 60_000 + 1_000,
      expiresInMs: 30 * 86_400_000,
    });
    expect((await call("GET", "/get-session")).status).toBe(403);
    expect((await call("POST", "/update-user", { name: "Renamed" })).status).toBe(403);
    const [user] = await db()
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, SYNTHETIC_USER_ID));
    expect(user?.name).not.toBe("Renamed");
    expect((await call("POST", "/sign-out", {})).status).toBe(200);
  });

  it("[P5-12] a fresh session can read, not act: every action and Better Auth change is refused, sign-out works (LOW 3)", async () => {
    const act = defineAction({
      name: "test.any",
      input: z.object({}),
      authorize: (_input, principal) => {
        return requireCustomer(principal);
      },
      handler: () => Promise.resolve("ran"),
    });
    const principalOf = (userId: string) =>
      loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });
    const customer = await makeUser();
    expect(await runAsPrincipal(await principalOf(customer.id), () => act({}))).toEqual({
      ok: true,
      data: "ran",
    });
    expect(await runAsPrincipal(await principalOf(SYNTHETIC_USER_ID), () => act({}))).toMatchObject(
      { ok: false, error: { code: "FORBIDDEN" } },
    );

    const origin = process.env.APP_URL ?? "http://localhost:3000";
    const s = await mintSyntheticSession();
    const post = (path: string, body: unknown) =>
      authRoute.POST(
        new Request(`${origin}/api/auth${path}`, {
          method: "POST",
          headers: {
            cookie: `${s.cookieName}=${s.cookie}`,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    expect((await post("/update-user", { name: "Renamed" })).status).toBe(403);
    const [user] = await db()
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, SYNTHETIC_USER_ID));
    expect(user?.name).toBe("Synthetic check");
    expect((await post("/sign-out", {})).status).toBe(200);
    expect(await countSyntheticSessions()).toBe(0);
  });

  it("[P5-12] a forged or unsigned cookie is not a session", async () => {
    const s = await mintSyntheticSession();
    const token = decodeURIComponent(s.cookie).split(".")[0] ?? "";
    expect(await sessionFromHeaders(headersWith(`${s.cookieName}=${token}`))).toBeNull();
    expect(await sessionFromHeaders(headersWith(`${s.cookieName}=${token}.forged`))).toBeNull();
  });

  it("[P5-12] refuses a tampered account before minting (planted as a superuser, past the seal)", async () => {
    expect(await syntheticAccountProblem()).toBeNull();
    const plant = async (
      label: string,
      add: ReturnType<typeof sql>,
      undo: ReturnType<typeof sql>,
    ): Promise<void> => {
      await db().execute(add);
      try {
        expect(await syntheticAccountProblem(), label).not.toBeNull();
        await expect(mintSyntheticSession(), label).rejects.toThrow(/synthetic session refused/);
        expect(await countSyntheticSessions(), label).toBe(0);
      } finally {
        await db().execute(undo);
      }
    };
    const id = SYNTHETIC_USER_ID;
    const shop = await makeShop();
    await plant(
      "password",
      sql`INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
          VALUES (gen_random_uuid(), ${id}, 'credential', ${id}, 'hash', now(), now())`,
      sql`DELETE FROM accounts WHERE user_id = ${id}`,
    );
    await plant(
      "membership",
      sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${newId()}, ${id}, ${shop.id})`,
      sql`DELETE FROM memberships WHERE user_id = ${id}`,
    );
    await plant(
      "staff",
      sql`INSERT INTO shop_staff (id, shop_id, user_id, role) VALUES (${newId()}, ${shop.id}, ${id}, 'staff')`,
      sql`DELETE FROM shop_staff WHERE user_id = ${id}`,
    );
    await plant(
      "admin",
      sql`INSERT INTO admin_members (user_id, role) VALUES (${id}, 'support')`,
      sql`DELETE FROM admin_members WHERE user_id = ${id}`,
    );
    await plant(
      "blocked",
      sql`UPDATE users SET blocked_at = now() WHERE id = ${id}`,
      sql`UPDATE users SET blocked_at = NULL WHERE id = ${id}`,
    );
    await plant(
      "email",
      sql`UPDATE users SET email = 'someone@example.test' WHERE id = ${id}`,
      sql`UPDATE users SET email = 'synthetic-check@mozrewards.invalid' WHERE id = ${id}`,
    );
    await db().execute(sql`DELETE FROM users WHERE id = ${id}`);
    expect(await syntheticAccountProblem()).toBe("the test account is missing (migration 0144)");
    await ensureSyntheticAccount();
    expect(await syntheticAccountProblem()).toBeNull();
  });

  it("[P5-12] a run records its heartbeat (value = ms) and one audit row with counts only", async () => {
    await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'synthetic:%'`);
    await recordSyntheticRun({ ok: true, checks: 5, failed: 0, refused: false, ms: 2345 });
    await recordSyntheticRun({ ok: false, checks: 5, failed: 2, refused: false, ms: 9000 });
    const beats = await db()
      .select({ name: jobHeartbeats.name, value: jobHeartbeats.value })
      .from(jobHeartbeats)
      .where(sql`${jobHeartbeats.name} LIKE 'synthetic:%'`)
      .orderBy(jobHeartbeats.name);
    expect(beats).toEqual([
      { name: SYNTHETIC_HEARTBEATS.ok, value: 2345 },
      { name: SYNTHETIC_HEARTBEATS.failed, value: 9000 },
    ]);
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "synthetic.check")))
      .orderBy(desc(auditLogs.at))
      .limit(1);
    expect(row).toMatchObject({
      actorId: null,
      actorRole: "system",
      entity: "synthetic_check",
      meta: { ok: false, checks: 5, failed: 2, refused: false, ms: 9000 },
    });
    await db().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'synthetic:%'`);
  });
});

/**
 * Runs `fn` with only the pools a real process of `kind` opens, then puts the test process's pools back. The test
 * process holds every pool, which hid KI-272 (pattern: asWorkerProcess in fraud-award-check.test.ts).
 */
async function asProcess<T>(kind: DbProcess, fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { __mozDbs?: unknown; __mozDbProcess?: unknown };
  const saved = { dbs: g.__mozDbs, kind: g.__mozDbProcess };
  g.__mozDbs = undefined;
  g.__mozDbProcess = undefined;
  // Better Auth keeps its instance (and the auth pool it was built on) per process: build a fresh one on this
  // process's pools, and drop it again after (design check MEDIUM 1).
  resetAuthForTests();
  setDbProcess(kind);
  try {
    return await fn();
  } finally {
    resetAuthForTests();
    await closeDbPools();
    g.__mozDbs = saved.dbs;
    g.__mozDbProcess = saved.kind;
  }
}

/** The role pools this process has opened so far. */
const openPools = (): string[] =>
  Object.keys((globalThis as unknown as { __mozDbs?: object }).__mozDbs ?? {}).sort();

describe("[P5-12] the synthetic checks' own process (KI-272)", () => {
  it("[P5-12] with only its auth + system connections a whole run works: account check, mint, count, record, delete", async () => {
    await asProcess("synthetic", async () => {
      expect(await syntheticAccountProblem()).toBeNull();
      const s = await mintSyntheticSession();
      expect(s.cookie).toMatch(/\./);
      expect(await countSyntheticSessions()).toBe(1);
      await recordSyntheticRun({ ok: true, checks: 5, failed: 0, refused: false, ms: 1200 });
      expect(await deleteSyntheticSessions()).toBe(1);
      // Everything went through the two pools this process opened (Better Auth's insert included).
      expect(openPools()).toEqual(["auth", "system"]);
    });
  });

  it("[P5-12] a worker process can't mint it (no auth pool), and a web process can't check the account (no system pool)", async () => {
    await asProcess("worker", async () => {
      await expect(mintSyntheticSession()).rejects.toThrow(
        /the worker process has no "auth" database pool/,
      );
    });
    await asProcess("web", async () => {
      await expect(syntheticAccountProblem()).rejects.toThrow(
        /the web process has no "system" database pool/,
      );
    });
  });
});
