import { createHash, randomBytes, randomInt } from "node:crypto";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as authRoute from "@/app/api/auth/[...all]/route";
import { setFeatureFlag } from "@/features/flags/actions";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { setDeviceTestContext, settleDeviceSignals } from "@/server/auth/device-signal";
import {
  REVIEW_ACCESS_MAX_MS,
  reviewAccessOpen,
  reviewCodeProblem,
} from "@/server/auth/review-access";
import {
  REVIEW_EMAIL,
  REVIEW_SELLER_EMAIL,
  REVIEW_SELLER_ID,
  REVIEW_SESSION_MAX_MS,
  REVIEW_USER_ID,
} from "@/server/auth/review-account";
import {
  countReviewFailure,
  REVIEW_FAILURES_ALERT,
  REVIEW_FAILURES_STOP,
} from "@/server/auth/review-switch";
import { sessionFromHeaders } from "@/server/auth/session";
import { streamDeadline } from "@/server/auth/stream-sessions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  deviceSignals,
  featureFlags,
  sessions,
  users,
  verifications,
} from "@/server/db/schema";
import { healthTick } from "@/server/jobs/health-monitor";
import type { Alerter } from "@/server/ops/alerts";
import { securityAlert } from "@/server/security/alert";
import type * as AlertModule from "@/server/security/alert";
import type * as RateLimitModule from "@/server/security/rate-limit";
import type * as RequestModule from "@/server/security/request";
import { hashIp } from "@/server/services/audit";
import { readFlagStates } from "@/server/services/flags";
import { makeActor } from "@/server/testing/factories";
import { ensureReviewAccount } from "@/server/testing/review";
import { ageUserSessions, makeUser } from "../fixtures/factories";

/**
 * W7 part 2 (C-327, docs/plans/review-account.md): the Google reviewers' sign-in and the walls around its session.
 */

// A request that names a client address is read as behind Caddy, so the per-IP limits are live (as analytics.test.ts).
vi.mock("@/server/security/request", async (importOriginal) => {
  const actual = await importOriginal<typeof RequestModule>();
  return {
    ...actual,
    clientIp: (headers: Headers) =>
      headers.has("x-forwarded-for") ? actual.clientIp(headers, "caddy") : actual.clientIp(headers),
  };
});
vi.mock("@/server/security/alert", async (importOriginal) => ({
  ...(await importOriginal<typeof AlertModule>()),
  securityAlert: vi.fn(),
}));
/** Redis down for the review sign-in's own limits only. */
const redis = vi.hoisted(() => ({ down: false }));
vi.mock("@/server/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimitModule>();
  return {
    ...actual,
    limit: (opts: RateLimitModule.LimitOptions) =>
      redis.down && opts.key.startsWith("review-sign-in")
        ? Promise.resolve({
            ok: opts.onError === "open",
            remaining: 0,
            resetAt: new Date(),
            degraded: true as const,
          })
        : actual.limit(opts),
  };
});

const ORIGIN = process.env.APP_URL ?? "http://localhost:3000";
/** 32 base62 characters, as the real one. */
const CODE = randomBytes(16).toString("hex");
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
/** The health job, its alerts going nowhere. */
const raise = vi.fn<Alerter["raise"]>(() => Promise.resolve("sent"));
const alerter: Alerter = {
  raise,
  flush: () => Promise.resolve(0),
};
const runHealthJob = () => healthTick({ alerter });
/** A fresh address per test, so no test spends another's tries. */
let ip = "";

/** The admin owner who set the switch. */
let adminId = "";

async function setSwitch(enabled: boolean, ageMs = 0): Promise<void> {
  const updatedAt = new Date(Date.now() - ageMs);
  // Inserted afresh: an update's updated_at is always the database's own now().
  await db().delete(featureFlags).where(eq(featureFlags.key, "review_access"));
  await db()
    .insert(featureFlags)
    .values({ key: "review_access", enabled, updatedAt, updatedBy: adminId });
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  authRoute.POST(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
      body: JSON.stringify(body),
    }),
  );
const signIn = (
  body: unknown = { email: REVIEW_EMAIL, code: CODE },
  headers: Record<string, string> = {},
) => post("/sign-in/review", body, { origin: ORIGIN, ...headers });

const sessionRows = () => db().select().from(sessions).where(eq(sessions.userId, REVIEW_USER_ID));
async function outcomes(): Promise<unknown[]> {
  const rows = await db()
    .select({ meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "auth.review_sign_in"), eq(auditLogs.ipHash, hashIp(ip))))
    .orderBy(desc(auditLogs.at));
  return rows.map((r) => (r.meta as { outcome?: unknown }).outcome);
}
/** The cookies a browser keeps from a response: of two with one name, the later (the hook's own refresh comes first). */
function browserCookies(res: Response): Headers {
  const jar = new Map<string, string>();
  for (const cookie of res.headers.getSetCookie()) {
    const pair = cookie.split(";")[0] ?? "";
    jar.set(pair.slice(0, pair.indexOf("=")), pair);
  }
  return new Headers({ cookie: [...jar.values()].join("; ") });
}
/** Signs in and answers the cookie header to send with it. */
async function signedIn(): Promise<Headers> {
  const res = await signIn();
  expect(res.status).toBe(200);
  return browserCookies(res);
}
const cookieOf = (h: Headers): Record<string, string> => ({ cookie: h.get("cookie") ?? "" });
async function expectRefused(res: Response, status = 401): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.getSetCookie()).toEqual([]);
  expect(await sessionRows()).toHaveLength(0);
}

beforeEach(async () => {
  ip = `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`;
  vi.stubEnv("REVIEW_CODE_SHA256", sha256(CODE));
  vi.stubEnv("FLAG_REVIEW_ACCESS", "");
  await ensureReviewAccount();
  await db().delete(sessions).where(eq(sessions.userId, REVIEW_USER_ID));
  adminId = (await makeUser()).id;
  await setSwitch(true);
});
afterEach(async () => {
  redis.down = false;
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await db().delete(featureFlags).where(eq(featureFlags.key, "review_access"));
});

describe("[P5-13] W7: the review sign-in", () => {
  it("[P5-13] the right email and code give one 2-hour session for the review account, on record without either", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    vi.stubEnv("ACCESS_ALLOWLIST", "nobody@test.moz.invalid");
    const res = await signIn({ email: ` ${REVIEW_EMAIL.toUpperCase()} `, code: ` ${CODE}\n` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const cookies = res.headers.getSetCookie().filter((c) => c.includes("session_token="));
    expect(cookies.length).toBeGreaterThan(0);
    for (const cookie of cookies) {
      const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)?.[1]);
      expect(maxAge).toBeGreaterThan(REVIEW_SESSION_MAX_MS / 1000 - 60);
      expect(maxAge).toBeLessThanOrEqual(REVIEW_SESSION_MAX_MS / 1000);
      expect(cookie).toMatch(/HttpOnly/i);
    }
    const [row, ...more] = await sessionRows();
    expect(more).toEqual([]);
    expect(row?.mfaVerified).toBe(false);
    expect((row?.expiresAt.getTime() ?? 0) - Date.now()).toBeLessThanOrEqual(REVIEW_SESSION_MAX_MS);
    expect((await sessionFromHeaders(browserCookies(res)))?.user.id).toBe(REVIEW_USER_ID);

    const [audit] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "auth.review_sign_in"), eq(auditLogs.ipHash, hashIp(ip))));
    expect(audit).toMatchObject({
      actorId: REVIEW_USER_ID,
      actorRole: "customer",
      entity: "user",
      entityId: REVIEW_USER_ID,
      meta: { outcome: "ok" },
    });
    expect(JSON.stringify(audit)).not.toContain(CODE);
    expect(JSON.stringify(audit)).not.toContain(REVIEW_EMAIL);
  });

  it("[P5-13] a wrong code, another email and a malformed body get the same 401, no session, one row each", async () => {
    const customer = await makeUser();
    const answers = [
      await signIn({ email: REVIEW_EMAIL, code: `${CODE}x` }),
      await signIn({ email: customer.email, code: CODE }),
      await signIn({ email: REVIEW_SELLER_EMAIL, code: CODE }),
      await signIn({ email: { $ne: "" }, code: [CODE] }),
    ];
    const bodies = new Set<string>();
    for (const res of answers) {
      bodies.add(await res.clone().text());
      await expectRefused(res);
    }
    expect(bodies.size).toBe(1);
    expect(await outcomes()).toEqual(["wrong_code", "wrong_email", "wrong_email", "wrong_code"]);
    expect(await db().select().from(sessions).where(eq(sessions.userId, customer.id))).toHaveLength(
      0,
    );
  });

  it.each<[string, () => Promise<void> | void]>([
    ["the switch is off", () => setSwitch(false)],
    [
      "nobody ever set the switch",
      async () => {
        await db().delete(featureFlags).where(eq(featureFlags.key, "review_access"));
      },
    ],
    ["it went on more than 14 days ago", () => setSwitch(true, REVIEW_ACCESS_MAX_MS + 1_000)],
    [
      "the admin who set it was deleted (which touches the row, so its 14 days would start again)",
      async () => {
        await setSwitch(true, REVIEW_ACCESS_MAX_MS + 1_000);
        await db().delete(users).where(eq(users.id, adminId));
      },
    ],
    ["the secret is missing", () => void vi.stubEnv("REVIEW_CODE_SHA256", "")],
    ["the secret is malformed", () => void vi.stubEnv("REVIEW_CODE_SHA256", CODE)],
    ["the environment forces it off", () => void vi.stubEnv("FLAG_REVIEW_ACCESS", "false")],
    ["the environment holds anything else", () => void vi.stubEnv("FLAG_REVIEW_ACCESS", "maybe")],
    [
      "FLAG_REVIEW_ACCESS=true over a stored off",
      async () => {
        await setSwitch(false);
        vi.stubEnv("FLAG_REVIEW_ACCESS", "true");
      },
    ],
  ])("[P5-13] 404 while closed: %s", async (_name, close) => {
    await close();
    expect(await reviewAccessOpen()).toBe(false);
    await expectRefused(await signIn(), 404);
    expect(await outcomes()).toEqual(["off"]);
  });

  it("[P5-13] stays open up to 14 days, and a bad secret only says so (names, never the value)", async () => {
    await setSwitch(true, REVIEW_ACCESS_MAX_MS - 60_000);
    expect(await reviewAccessOpen()).toBe(true);
    expect(reviewCodeProblem({})).toBeNull();
    expect(reviewCodeProblem({ REVIEW_CODE_SHA256: sha256(CODE) })).toBeNull();
    const problem = reviewCodeProblem({ REVIEW_CODE_SHA256: CODE });
    expect(problem).toContain("REVIEW_CODE_SHA256");
    expect(problem).not.toContain(CODE);
  });

  it("[P5-13] five tries per address in 15 minutes: the right code is refused after them, with one row for it", async () => {
    for (let i = 0; i < 5; i++)
      await expectRefused(await signIn({ email: REVIEW_EMAIL, code: "x" }));
    await expectRefused(await signIn());
    await expectRefused(await signIn());
    expect(await outcomes()).toEqual(["limited", ...Array<string>(5).fill("wrong_code")]);
    ip = "10.255.255.254";
    expect((await signIn()).status).not.toBe(404); // another address has its own tries
  });

  it("[P5-13] Redis down: refused (fails closed), no session, and the log can't be flooded", async () => {
    redis.down = true;
    await expectRefused(await signIn());
    await expectRefused(await signIn());
    expect(await outcomes()).toEqual(["unavailable"]);
  });

  it("[P5-13] a missing or foreign Origin is refused before anything is judged", async () => {
    const body = { email: REVIEW_EMAIL, code: CODE };
    await expectRefused(await post("/sign-in/review", body), 403);
    await expectRefused(await signIn(body, { origin: "https://evil.example" }), 403);
    await expectRefused(await signIn(body, { origin: "null" }), 403);
    await expectRefused(await signIn(body, { origin: "https://evil.example", cookie: "a=b" }), 403);
    expect(await outcomes()).toEqual([]);
  });

  it("[P5-13] signing in again ends the earlier session, also from the signed-in browser", async () => {
    const first = await signedIn();
    const again = await signIn(undefined, cookieOf(first));
    expect(again.status).toBe(200);
    expect(await sessionRows()).toHaveLength(1);
    expect(await sessionFromHeaders(first)).toBeNull();
    expect((await sessionFromHeaders(browserCookies(again)))?.user.id).toBe(REVIEW_USER_ID);
  });

  it("[P5-13] a blocked review account (the emergency stop) gets no session", async () => {
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, REVIEW_USER_ID));
    try {
      await expectRefused(await signIn());
      expect(await outcomes()).toEqual(["refused"]);
    } finally {
      await db().update(users).set({ blockedAt: null }).where(eq(users.id, REVIEW_USER_ID));
    }
  });
});

describe("[P5-13] W7: only a 32-character base62 code can sign in", () => {
  it("[P5-13] a secret made from an empty value is no secret: closed, said at boot, a blank code signs nobody in", async () => {
    vi.stubEnv("REVIEW_CODE_SHA256", sha256(""));
    expect(await reviewAccessOpen()).toBe(false);
    expect(reviewCodeProblem()).toMatch(/REVIEW_CODE_SHA256/);
    for (const code of ["", "   ", undefined])
      await expectRefused(await signIn({ email: REVIEW_EMAIL, code }), 404);
  });

  it("[P5-13] another length or alphabet is refused even when its hash matches", async () => {
    for (const code of [CODE.slice(1), `${CODE}a`, `${CODE.slice(1)}-`, `${CODE.slice(1)}é`]) {
      vi.stubEnv("REVIEW_CODE_SHA256", sha256(code));
      await expectRefused(await signIn({ email: REVIEW_EMAIL, code }));
    }
    expect(await outcomes()).toEqual(["wrong_code", "wrong_code", "wrong_code", "wrong_code"]);
  });
});

describe("[P5-13] W7: the walls around a review session", () => {
  it("[P5-13] past 2 hours it is refused by the app and by Better Auth, whatever its expiry says", async () => {
    const h = await signedIn();
    expect((await sessionFromHeaders(h))?.user.id).toBe(REVIEW_USER_ID);
    await ageUserSessions(REVIEW_USER_ID, {
      createdAgoMs: REVIEW_SESSION_MAX_MS + 1_000,
      expiresInMs: 30 * 86_400_000,
    });
    expect(await sessionFromHeaders(h)).toBeNull();
    const read = await authRoute.GET(
      new Request(`${ORIGIN}/api/auth/get-session`, { headers: cookieOf(h) }),
    );
    expect(read.status).toBe(403);
  });

  it("[P5-13] switched off: the next request is refused and the health job deletes the session", async () => {
    const h = await signedIn();
    await setSwitch(false, 120_000);
    expect(await sessionFromHeaders(h)).toBeNull();
    const read = await authRoute.GET(
      new Request(`${ORIGIN}/api/auth/get-session`, { headers: cookieOf(h) }),
    );
    expect(read.status).toBe(403);
    expect(await sessionRows()).toHaveLength(1);
    await runHealthJob();
    expect(await sessionRows()).toHaveLength(0);
    // One alert: the next minute finds nothing.
    await runHealthJob();
    const reviewAlerts = raise.mock.calls.filter(([a]) => a.kind === "auth.review_session");
    expect(reviewAlerts).toEqual([
      [{ kind: "auth.review_session", category: "security", detail: { sessions: 1 } }],
    ]);
  });

  it("[P5-13] switched off a moment ago: the health job deletes the session and raises nothing", async () => {
    await signedIn();
    await setSwitch(false, 30_000);
    await runHealthJob();
    expect(await sessionRows()).toHaveLength(0);
    expect(raise.mock.calls.filter(([a]) => a.kind === "auth.review_session")).toEqual([]);
  });

  it("[P5-13] switched on: the health job keeps a fresh session (the worker holds no code) and deletes one past 2 hours", async () => {
    await signedIn();
    vi.stubEnv("REVIEW_CODE_SHA256", "");
    await runHealthJob();
    expect(await sessionRows()).toHaveLength(1);
    await ageUserSessions(REVIEW_USER_ID, { createdAgoMs: REVIEW_SESSION_MAX_MS + 1_000 });
    await runHealthJob();
    expect(await sessionRows()).toHaveLength(0);
  });

  it("[P5-13] reading the session never gives its cookie more than what is left of the 2 hours", async () => {
    const h = await signedIn();
    await ageUserSessions(REVIEW_USER_ID, { createdAgoMs: REVIEW_SESSION_MAX_MS - 600_000 });
    const read = await authRoute.GET(
      new Request(`${ORIGIN}/api/auth/get-session`, { headers: cookieOf(h) }),
    );
    expect(read.status).toBe(200);
    const last = read.headers
      .getSetCookie()
      .filter((c) => c.includes("session_token="))
      .at(-1);
    if (last) expect(Number(/Max-Age=(\d+)/i.exec(last)?.[1])).toBeLessThanOrEqual(600);
  });

  it("[P5-13] only /get-session, /sign-out and the sign-in itself answer a review session", async () => {
    const h = await signedIn();
    const headers = { origin: ORIGIN, ...cookieOf(h) };
    const refused: Array<[string, unknown]> = [
      ["/update-user", { name: "Renamed" }],
      ["/change-password", { currentPassword: "x", newPassword: "a-long-new-password" }],
      ["/two-factor/enable", { password: "x" }],
      ["/passkey/verify-registration", { response: {} }],
    ];
    for (const [path, body] of refused)
      expect((await post(path, body, headers)).status, path).toBe(403);
    // Not served to anyone (routes.ts); the hook would refuse them too.
    for (const path of ["/list-sessions", "/delete-user", "/revoke-sessions"])
      expect((await post(path, {}, headers)).status, path).toBe(404);
    for (const path of ["/passkey/list-user-passkeys", "/passkey/generate-register-options"]) {
      const res = await authRoute.GET(new Request(`${ORIGIN}/api/auth${path}`, { headers }));
      expect(res.status, path).toBe(403);
    }
    const [user] = await db().select().from(users).where(eq(users.id, REVIEW_USER_ID));
    expect(user?.name).not.toBe("Renamed");
    const read = await authRoute.GET(new Request(`${ORIGIN}/api/auth/get-session`, { headers }));
    expect(read.status).toBe(200);
    expect((await post("/sign-out", {}, headers)).status).toBe(200);
    expect(await sessionRows()).toHaveLength(0);
  });

  it("[P5-13] signing in leaves no device signal for the review account (A7); a customer's sign-in leaves one", async () => {
    const phone = {
      "x-forwarded-for": ip,
      "user-agent":
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    };
    const signals = (userId: string) =>
      db()
        .select({ source: deviceSignals.source, browser: deviceSignals.browser })
        .from(deviceSignals)
        .where(eq(deviceSignals.userId, userId));
    const customer = await makeUser({ password: null });
    const customerSignsIn = async () => {
      const token = randomBytes(24).toString("hex");
      await db()
        .insert(verifications)
        .values({
          id: newId(),
          identifier: `magic-link:${createHash("sha256").update(token).digest("base64url")}`,
          value: JSON.stringify({ type: "magic-link", email: customer.email }),
          expiresAt: new Date(Date.now() + 600_000),
        });
      const res = await getAuth().handler(
        new Request(`${ORIGIN}/api/auth/magic-link/verify?token=${token}`, { headers: phone }),
      );
      expect(res.status).toBeLessThan(400);
      return settleDeviceSignals();
    };
    setDeviceTestContext({ trusted: "caddy" });
    try {
      await settleDeviceSignals();
      expect((await signIn(undefined, phone)).status).toBe(200);
      expect(await settleDeviceSignals()).toEqual([]);
      expect(await sessionRows()).toHaveLength(1);
      expect(await signals(REVIEW_USER_ID)).toEqual([]);
      // KI-291: a capture gives up after 200 ms by design; one that did is taken again.
      for (let tries = 1; (await customerSignsIn()).includes("timeout") && tries < 5; tries++);
      expect(await signals(customer.id)).toEqual([{ source: "sign_in", browser: "Chrome" }]);
    } finally {
      await settleDeviceSignals();
      setDeviceTestContext(undefined);
    }
  });

  it("[P5-13] no other path makes a review session: an email link, a direct create; the seller never gets one", async () => {
    for (const [id, email] of [
      [REVIEW_USER_ID, REVIEW_EMAIL],
      [REVIEW_SELLER_ID, REVIEW_SELLER_EMAIL],
    ] as const) {
      const token = randomBytes(24).toString("hex");
      await db()
        .insert(verifications)
        .values({
          id: newId(),
          identifier: `magic-link:${createHash("sha256").update(token).digest("base64url")}`,
          value: JSON.stringify({ type: "magic-link", email }),
          expiresAt: new Date(Date.now() + 600_000),
        });
      const res = await getAuth().handler(
        new Request(`${ORIGIN}/api/auth/magic-link/verify?token=${token}`),
      );
      expect(res.status, email).toBe(403);
      const { internalAdapter } = await getAuth().$context;
      await expect(internalAdapter.createSession(id), email).rejects.toThrow();
      expect(await db().select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
    }
  });

  it("[P5-13] a live stream ends at 2 hours, and at once while the switch is off", async () => {
    const created = new Date();
    expect(await streamDeadline(REVIEW_USER_ID, created)).toBe(
      created.getTime() + REVIEW_SESSION_MAX_MS,
    );
    await setSwitch(false);
    expect(await streamDeadline(REVIEW_USER_ID, created)).toBe(0);
  });
});

describe("[P5-13] W7: failed tries across the page (A6)", () => {
  const alerts = () => vi.mocked(securityAlert).mock.calls;
  const failTimes = (n: number) =>
    Promise.all(Array.from({ length: n }, () => countReviewFailure()));
  const row = async () =>
    (await db().select().from(featureFlags).where(eq(featureFlags.key, "review_access")))[0];
  const asOwner = async (enabled: boolean) => {
    const { user } = await makeActor("admin_owner");
    const principal = await loadPrincipal({
      userId: user.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const [flag] = await readFlagStates(["review_access"]);
    const res = await runAsPrincipal(principal, () =>
      setFeatureFlag({ key: "review_access", enabled, base: flag?.version ?? null }),
    );
    expect(res).toMatchObject({ ok: true });
    return user.id;
  };

  it("[P5-13] the 10th failed try in a day, from any address, raises one alert; a right one doesn't count", async () => {
    await failTimes(REVIEW_FAILURES_ALERT - 2);
    expect((await signIn()).status).toBe(200);
    await signIn({ email: REVIEW_EMAIL, code: "wrong" });
    expect(alerts()).toEqual([]);
    await signIn({ email: "someone@example.test", code: CODE });
    await failTimes(3);
    expect(alerts()).toEqual([["auth.review_failures", { failures: REVIEW_FAILURES_ALERT }]]);
    expect(await reviewAccessOpen()).toBe(true);
  });

  it("[P5-13] the 100th turns the switch off once, audited as the system, and ends the session; on again counts afresh", async () => {
    await signedIn();
    await failTimes(REVIEW_FAILURES_STOP - 1);
    expect(await reviewAccessOpen()).toBe(true);
    expect(await sessionRows()).toHaveLength(1);
    const before = new Date(Date.now() - 1_000);
    await failTimes(5);
    expect(await reviewAccessOpen()).toBe(false);
    expect(await row()).toMatchObject({ enabled: false, updatedBy: null });
    expect(await sessionRows()).toHaveLength(0);
    expect(alerts().filter(([kind]) => kind === "auth.review_stopped")).toHaveLength(1);
    const audited = await db()
      .select({ role: auditLogs.actorRole, actorId: auditLogs.actorId, meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "feature_flag.set"),
          eq(auditLogs.entityId, "review_access"),
          gt(auditLogs.at, before),
        ),
      );
    expect(audited).toEqual([
      {
        role: "system",
        actorId: null,
        meta: { from: true, to: false, reason: "failed_sign_ins" },
      },
    ]);
    expect((await signIn()).status).toBe(404);

    vi.mocked(securityAlert).mockClear();
    const adminOwner = await asOwner(true);
    expect(alerts()).toEqual([["auth.review_access_on", { adminId: adminOwner }]]);
    expect(await reviewAccessOpen()).toBe(true);
    await failTimes(1);
    expect(await reviewAccessOpen()).toBe(true);
  });

  it("[P5-13] an admin owner's switch-off ends the session at once", async () => {
    await signedIn();
    await asOwner(false);
    expect(await sessionRows()).toHaveLength(0);
  });

  it("[P5-13] the sign-in's database role can only turn this one switch off", async () => {
    const asAuth = (q: ReturnType<typeof sql>) => dbAs("auth").execute(q);
    await expect(
      asAuth(
        sql`UPDATE feature_flags SET enabled = true, updated_by = NULL WHERE key = 'review_access'`,
      ),
    ).rejects.toThrow();
    await expect(
      asAuth(sql`UPDATE feature_flags SET enabled = false WHERE key = 'review_access'`),
    ).rejects.toThrow();
    await expect(
      asAuth(sql`UPDATE feature_flags SET key = 'marketplace' WHERE key = 'review_access'`),
    ).rejects.toThrow();
    await db()
      .insert(featureFlags)
      .values({ key: "marketplace", enabled: true })
      .onConflictDoNothing();
    const others = await asAuth(
      sql`UPDATE feature_flags SET enabled = false, updated_by = NULL WHERE key <> 'review_access' RETURNING key`,
    );
    expect([...others]).toEqual([]);
    await db().delete(featureFlags).where(eq(featureFlags.key, "marketplace"));
  });
});
