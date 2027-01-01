import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  type BreakGlassInput,
  breakGlassInputSchema,
  newBreakGlassSecrets,
} from "@/lib/break-glass";
import { newId } from "@/lib/id";
import { totpCode } from "@/lib/totp-secret";
import { getAuth } from "@/server/auth/auth";
import {
  breakGlassFailureAlertKey,
  recordBreakGlassFailure,
  recordBreakGlassSignIn,
} from "@/server/auth/break-glass";
import { sessionPastRoleLimit } from "@/server/auth/privileged";
import { streamDeadline } from "@/server/auth/stream-sessions";
import { decideAdminRole } from "@/server/authz/policies";
import { loadPrincipal } from "@/server/authz/principal";
import { mintAdminScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import {
  accounts,
  adminMembers,
  auditLogs,
  outbox,
  passkeys,
  sessions,
  twoFactors,
  users,
  verifications,
} from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import { isAppError } from "@/server/errors";
import type * as OutboxModule from "@/server/jobs/outbox";
import { closeQueues } from "@/server/jobs/queues";
import { relayOnce } from "@/server/jobs/relay";
import { startWorkers } from "@/server/jobs/worker";
import { LOCAL_ALERT_EMAIL } from "@/server/ops/alerts";
import { transaction, withScope } from "@/server/repos/_base";
import { approveRecovery, openRecovery } from "@/server/repos/account-recoveries";
import { limiterRedis } from "@/server/security/rate-limit";
import type * as RequestModule from "@/server/security/request";
import {
  approveAccountRecovery,
  openAccountRecovery,
  RECOVERY_MESSAGES,
} from "@/server/services/account-recovery";
import {
  ADMIN_TEAM_MESSAGES,
  changeAdminRole,
  readAdminTeamPage,
  removeAdmin,
  resetAdminSecondFactor,
} from "@/server/services/admin-team";
import {
  BreakGlassRefused,
  createBreakGlassAccount,
  removeBreakGlassAccount,
} from "@/server/services/break-glass-account";
import { cookieHeaderFrom } from "../fixtures/auth";
import { fakeEmail, makeAdmin, makeUser } from "../fixtures/factories";
import { latestEmailTo } from "../support/mailpit";

/**
 * P5-07 step E (plan docs/plans/p5-07.md row 7; design check MED-9, LOW-14; Q7, Q8): the sealed break-glass owner.
 * The account is made by the CLI's service (as moz_worker, like on the host) and signs in for real (password, then
 * TOTP over HTTP); every sign-in writes its audit row and an `email:ops-alert` outbox row in one transaction (the
 * relay's first run delivers it; a failed write refuses the sign-in); failed attempts alert too; the database seals
 * the row from every web and definer role; it never counts as the last owner; its session lasts 30 minutes.
 */
vi.mock("@/server/security/request", async (importOriginal) => {
  const actual = await importOriginal<typeof RequestModule>();
  return { ...actual, clientIp: (headers: Headers) => actual.clientIp(headers, "caddy") };
});
vi.mock("@/server/security/alert", () => ({ securityAlert: vi.fn(), opsAlert: vi.fn() }));
const faults = vi.hoisted(() => ({ alertOutboxDown: false }));
vi.mock("@/server/jobs/outbox", async (importOriginal) => {
  const actual = await importOriginal<typeof OutboxModule>();
  return {
    ...actual,
    writeOutbox: ((...args: Parameters<typeof actual.writeOutbox>) => {
      if (faults.alertOutboxDown && args[3] === "ops-alert") {
        return Promise.reject(new Error("outbox insert failed (test)"));
      }
      return actual.writeOutbox(...args);
    }) as typeof actual.writeOutbox,
  };
});
const allow = vi.hoisted(() => ({ list: undefined as string | undefined }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  const { parseAdminAllowlist } = await import("@/server/security/admin-allowlist");
  return {
    ...actual,
    env: () => {
      const parsed = parseAdminAllowlist(allow.list);
      if (!parsed.ok) throw new Error(parsed.error);
      return { ...actual.env(), ADMIN_IP_ALLOWLIST: parsed.list };
    },
  };
});

const ORIGIN = "http://localhost:3000";
/** The CLI's scope (moz_worker), as scripts/break-glass.ts mints it. */
const CLI = systemScope("break-glass CLI (test)");
const ip = (): string => `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}::1`;
const AUTH_SECRET = (): string => process.env.AUTH_SECRET ?? "";
const post = (path: string, body: unknown, headers: Record<string, string>): Promise<Response> =>
  getAuth().handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
const hasSession = (res: Response): boolean =>
  res.headers.getSetCookie().some((c) => c.includes("session_token="));

async function until<T>(read: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function errorOf(run: () => Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    const e = pgError(err);
    return { code: e.code ?? "THROWN", ...(e.constraint ? { message: e.constraint } : {}) };
  }
  return {};
}

let input: BreakGlassInput;
let userId: string;

/** A fresh break-glass account, made the way the host CLI makes it (moz_worker). */
async function freshBreakGlass(): Promise<void> {
  await removeBreakGlassAccount(CLI);
  input = breakGlassInputSchema.parse({
    email: fakeEmail("break-glass"),
    name: "Break-glass admin",
    ...newBreakGlassSecrets(),
  });
  ({ userId } = await createBreakGlassAccount(CLI, input, {
    authSecret: AUTH_SECRET(),
  }));
}

/** Password, then the TOTP code, over HTTP from `from` (the real sign-in). */
async function signIn(from = ip(), code = totpCode(input.totpSecret)): Promise<Response> {
  const challenge = await post(
    "/sign-in/email",
    { email: input.email, password: input.password },
    { "x-forwarded-for": from },
  );
  expect(
    ((await challenge.clone().json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect,
  ).toBe(true);
  const cookie = cookieHeaderFrom(challenge).get("cookie") ?? "";
  return post("/two-factor/verify-totp", { code }, { cookie, "x-forwarded-for": from });
}

const alertRows = (kind: string) =>
  db()
    .select({ id: outbox.id, payload: outbox.payload, dispatchedAt: outbox.dispatchedAt })
    .from(outbox)
    .where(
      and(
        eq(outbox.jobName, "ops-alert"),
        sql`${outbox.payload}->'data'->>'kind' = ${kind}`,
        sql`${outbox.payload}->'data'->'detail'->>'userId' = ${userId}`,
      ),
    );
const auditRows = (action: "auth.break_glass_sign_in" | "auth.sign_in_failed") =>
  db()
    .select({ meta: auditLogs.meta, actorId: auditLogs.actorId })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, userId)))
    .orderBy(desc(auditLogs.at));

beforeEach(freshBreakGlass);
afterEach(() => {
  faults.alertOutboxDown = false;
  allow.list = undefined;
});
afterAll(async () => {
  await removeBreakGlassAccount(CLI);
});

describe("[P5-07] break-glass account: the CLI's create and remove", () => {
  it("[P5-07] creates a sealed owner with a verified TOTP, a password and its audit row; a second one is refused", async () => {
    const [member] = await db().select().from(adminMembers).where(eq(adminMembers.userId, userId));
    expect(member).toMatchObject({ role: "owner", active: true, breakGlass: true });
    const [user] = await db().select().from(users).where(eq(users.id, userId));
    expect(user).toMatchObject({ emailVerified: true, twoFactorEnabled: true });
    const [factor] = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
    expect(factor?.verified).toBe(true);
    expect(factor?.secret).not.toContain(input.totpSecret); // encrypted at rest
    const created = await db()
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "auth.break_glass_created"), eq(auditLogs.entityId, userId)));
    expect(created).toHaveLength(1);
    await expect(
      createBreakGlassAccount(
        CLI,
        { ...input, email: fakeEmail("break-glass-2") },
        { authSecret: AUTH_SECRET() },
      ),
    ).rejects.toThrow(BreakGlassRefused);
  });

  it("[P5-07] refuses an address that already has an account", async () => {
    await removeBreakGlassAccount(CLI);
    const taken = await makeUser({ email: fakeEmail("taken") });
    await expect(
      createBreakGlassAccount(CLI, { ...input, email: taken.email }, { authSecret: AUTH_SECRET() }),
    ).rejects.toMatchObject({ reason: "email_in_use" });
  });

  it("[P5-07] remove deletes its sessions, factor, password and admin row and frees the address", async () => {
    expect(hasSession(await signIn())).toBe(true);
    // E2 LOW-6: a passkey or trusted device (should one ever exist) goes too.
    await db().insert(passkeys).values({
      publicKey: "pk",
      userId,
      credentialID: randomUUID(),
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    await db()
      .insert(verifications)
      .values({
        identifier: `trust-device-${randomUUID()}`,
        value: userId,
        expiresAt: new Date(Date.now() + 60_000),
      });
    const removed = await removeBreakGlassAccount(CLI);
    expect(removed).toEqual({ userId });
    expect(await db().select().from(adminMembers).where(eq(adminMembers.userId, userId))).toEqual(
      [],
    );
    expect(await db().select().from(sessions).where(eq(sessions.userId, userId))).toEqual([]);
    expect(await db().select().from(twoFactors).where(eq(twoFactors.userId, userId))).toEqual([]);
    const [user] = await db()
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    expect(user?.email).toMatch(/@removed\.invalid$/);
    const removedAudit = await db()
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "auth.break_glass_removed"), eq(auditLogs.entityId, userId)));
    expect(removedAudit).toHaveLength(1);
    expect(await db().select().from(passkeys).where(eq(passkeys.userId, userId))).toEqual([]);
    expect(
      await db()
        .select()
        .from(verifications)
        .where(
          and(like(verifications.identifier, "trust-device-%"), eq(verifications.value, userId)),
        ),
    ).toEqual([]);
    // E2 LOW-6: creating and removing it each alert the developers (an outbox ops-alert row).
    const changes = await alertRows("auth.break_glass_changed");
    expect(
      changes
        .map((r) => (r.payload as { data: { detail: { action: string } } }).data.detail.action)
        .sort(),
    ).toEqual(["created", "removed"]);
    // The old password no longer signs in; the address can hold a new break-glass account.
    const again = await post(
      "/sign-in/email",
      { email: input.email, password: input.password },
      { "x-forwarded-for": ip() },
    );
    expect(hasSession(again)).toBe(false);
    expect(again.status).toBe(401);
    await createBreakGlassAccount(CLI, input, { authSecret: AUTH_SECRET() });
  });

  it("[P5-07] the credentials file is validated (strict; secrets of a sane length)", () => {
    expect(breakGlassInputSchema.safeParse({ ...input, extra: 1 }).success).toBe(false);
    expect(breakGlassInputSchema.safeParse({ ...input, password: "short" }).success).toBe(false);
    expect(breakGlassInputSchema.safeParse({ ...input, totpSecret: "x y" }).success).toBe(false);
    expect(breakGlassInputSchema.safeParse({ ...input, otpauthUri: "otpauth://x" }).success).toBe(
      true,
    );
  });
});

describe("[P5-07] break-glass sign-in alerts (MED-9)", () => {
  let workers: { close: () => Promise<void> } | undefined;
  beforeAll(() => {
    workers = startWorkers(["email"]);
  });
  afterAll(async () => {
    await workers?.close();
    await closeQueues();
  });

  it("[P5-07] a sign-in writes the audit row and the alert's outbox row; the relay's first run delivers the email", async () => {
    const from = ip();
    const res = await signIn(from);
    expect(hasSession(res)).toBe(true);
    const [audit] = await auditRows("auth.break_glass_sign_in");
    expect(audit).toMatchObject({ actorId: userId, meta: { method: "totp" } });
    const [row] = await alertRows("auth.break_glass_sign_in");
    expect(row).toBeDefined();
    const data = (row?.payload as { data: { category: string; detail: Record<string, unknown> } })
      .data;
    expect(data.category).toBe("security");
    expect(data.detail).toMatchObject({ userId, method: "totp" });
    expect(JSON.stringify(data)).not.toContain(input.email);
    expect(JSON.stringify(data)).not.toContain(from);
    // The relay's next pass (it runs every second in production) dispatches it; the email worker sends it.
    const started = Date.now();
    for (let i = 0; i < 20; i++) {
      await relayOnce();
      const [now] = await alertRows("auth.break_glass_sign_in");
      if (now?.dispatchedAt) break;
    }
    const mail = await latestEmailTo(LOCAL_ALERT_EMAIL, {
      subject: "security alert: auth.break_glass_sign_in",
      timeoutMs: 30_000,
    });
    expect(mail.subject).toContain("auth.break_glass_sign_in");
    expect(Date.now() - started).toBeLessThan(60_000);
  });

  it("[P5-14] W3: is created and signs in while the site is private, without being on the allow list", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    vi.stubEnv("ACCESS_ALLOWLIST", "nobody@test.moz.invalid");
    onTestFinished(() => void vi.unstubAllEnvs());
    await freshBreakGlass();
    expect(hasSession(await signIn())).toBe(true);
  });

  it("[P5-07] two sign-ins are two alerts (not deduplicated)", async () => {
    expect(hasSession(await signIn())).toBe(true);
    expect(hasSession(await signIn(ip(), totpCode(input.totpSecret, Date.now() + 30_000)))).toBe(
      true,
    );
    expect(await alertRows("auth.break_glass_sign_in")).toHaveLength(2);
    expect(await auditRows("auth.break_glass_sign_in")).toHaveLength(2);
  });

  it("[P5-07] mail transport down: the audit and outbox rows are committed anyway and the relay retries", async () => {
    expect(hasSession(await signIn())).toBe(true);
    const [row] = await alertRows("auth.break_glass_sign_in");
    if (!row) throw new Error("no alert row");
    // A dispatch failure (transport/queue down) leaves the row pending with a retry, never lost.
    const seen = { failed: false };
    for (let i = 0; i < 20 && !seen.failed; i++) {
      await relayOnce({
        dispatch: async (r) => {
          if (r.id === row.id) {
            seen.failed = true;
            throw new Error("transport down (test)");
          }
          return Promise.resolve();
        },
      });
    }
    expect(seen.failed).toBe(true);
    const [after] = await db()
      .select({ attempts: outbox.attempts, dispatchedAt: outbox.dispatchedAt })
      .from(outbox)
      .where(eq(outbox.id, row.id));
    expect(after).toMatchObject({ attempts: 1, dispatchedAt: null });
    expect(await auditRows("auth.break_glass_sign_in")).toHaveLength(1);
  });

  it("[P5-07] the alert's outbox insert failing refuses the sign-in (no session, no audit row)", async () => {
    faults.alertOutboxDown = true;
    const res = await signIn();
    expect(hasSession(res)).toBe(false);
    expect(res.status).toBe(503);
    expect(await db().select().from(sessions).where(eq(sessions.userId, userId))).toEqual([]);
    expect(await auditRows("auth.break_glass_sign_in")).toHaveLength(0);
    // And the writer refuses directly too (the same transaction rolls back).
    await expect(
      recordBreakGlassSignIn({ userId, ip: ip(), method: "totp" }, () =>
        Promise.reject(new Error("down")),
      ),
    ).rejects.toThrow("down");
    expect(await auditRows("auth.break_glass_sign_in")).toHaveLength(0);
  });

  it("[P5-07] E2 MED-4 + MED-A: wrong passwords alert once per account per 15 min (the rest audited and counted into the next alert); a wrong code always alerts", async () => {
    const wrongPassword = await post(
      "/sign-in/email",
      { email: input.email, password: `${input.password}x` },
      { "x-forwarded-for": ip() },
    );
    expect(wrongPassword.status).toBe(401);
    const first = await until(async () => {
      const rows = await alertRows("auth.break_glass_failed");
      return rows.length >= 1 ? rows : undefined;
    });
    expect((first[0]?.payload as { data: { detail: { factor: string } } }).data.detail.factor).toBe(
      "password",
    );
    // Inside the window: a wrong code still alerts (MED-A: it needs the right password); another wrong password is
    // audited, not emailed.
    const wrong = totpCode(input.totpSecret, Date.now() + 10 * 60_000);
    const res = await signIn(ip(), wrong === totpCode(input.totpSecret) ? "000000" : wrong);
    expect(hasSession(res)).toBe(false);
    await post(
      "/sign-in/email",
      { email: input.email, password: `${input.password}y` },
      { "x-forwarded-for": ip() },
    );
    const audited = await until(async () => {
      const rows = await auditRows("auth.sign_in_failed");
      return rows.length >= 3 ? rows : undefined;
    });
    expect(audited.map((r) => (r.meta as { factor: string }).factor).sort()).toEqual([
      "password",
      "password",
      "second-factor",
    ]);
    expect(audited.every((r) => (r.meta as { breakGlass?: boolean }).breakGlass === true)).toBe(
      true,
    );
    const inWindow = await until(async () => {
      const rows = await alertRows("auth.break_glass_failed");
      return rows.length >= 2 ? rows : undefined;
    });
    expect(
      inWindow
        .map((r) => (r.payload as { data: { detail: { factor: string } } }).data.detail.factor)
        .sort(),
    ).toEqual(["password", "second-factor"]);
    // The window ends: the next wrong password alerts again and reports the one folded.
    await limiterRedis().del(breakGlassFailureAlertKey(userId));
    await post(
      "/sign-in/email",
      { email: input.email, password: `${input.password}z` },
      { "x-forwarded-for": ip() },
    );
    const second = await until(async () => {
      const rows = await alertRows("auth.break_glass_failed");
      return rows.length >= 3 ? rows : undefined;
    });
    const suppressed = second.map(
      (r) => (r.payload as { data: { suppressed: number } }).data.suppressed,
    );
    expect(suppressed.sort()).toEqual([0, 0, 1]);
  });

  it("[P5-07] E2 re-review MED-A: an open password window never hides a code-step or reasoned failure", async () => {
    await recordBreakGlassFailure({ userId, ip: ip(), factor: "password" });
    await recordBreakGlassFailure({ userId, ip: ip(), factor: "password" });
    await recordBreakGlassFailure({ userId, ip: ip(), factor: "second-factor" });
    await recordBreakGlassFailure({ userId, ip: ip(), factor: "second-factor" });
    await recordBreakGlassFailure({
      userId,
      ip: ip(),
      factor: "second-factor",
      reason: "admin-ip-allowlist",
    });
    const alerts = await alertRows("auth.break_glass_failed");
    expect(
      alerts
        .map((r) => {
          const d = (r.payload as { data: { detail: { factor: string; reason?: string } } }).data
            .detail;
          return `${d.factor}${d.reason ? `:${d.reason}` : ""}`;
        })
        .sort(),
    ).toEqual(["password", "second-factor", "second-factor", "second-factor:admin-ip-allowlist"]);
    expect(await auditRows("auth.sign_in_failed")).toHaveLength(5);
  });

  it("[P5-07] E2 MED-4: with Redis down every failure alerts (never a missed alert)", async () => {
    const set = vi.spyOn(limiterRedis(), "set").mockRejectedValue(new Error("connection refused"));
    try {
      await recordBreakGlassFailure({ userId, ip: ip(), factor: "password" });
      await recordBreakGlassFailure({ userId, ip: ip(), factor: "password" });
    } finally {
      set.mockRestore();
    }
    expect(await alertRows("auth.break_glass_failed")).toHaveLength(2);
    expect(await auditRows("auth.sign_in_failed")).toHaveLength(2);
  });

  it("[P5-07] E2 LOW-5: the code step from off the admin allowlist is refused and alerts as a break-glass failure", async () => {
    allow.list = "203.0.113.0/24";
    const challenge = await post(
      "/sign-in/email",
      { email: input.email, password: input.password },
      { "x-forwarded-for": "203.0.113.7" },
    );
    const cookie = cookieHeaderFrom(challenge).get("cookie") ?? "";
    const res = await post(
      "/two-factor/verify-totp",
      { code: totpCode(input.totpSecret) },
      { cookie, "x-forwarded-for": "198.51.100.7" },
    );
    expect(hasSession(res)).toBe(false);
    const rows = await until(async () => {
      const r = await alertRows("auth.break_glass_failed");
      return r.length >= 1 ? r : undefined;
    });
    expect(
      (rows[0]?.payload as { data: { detail: Record<string, unknown> } }).data.detail,
    ).toMatchObject({
      factor: "second-factor",
      reason: "admin-ip-allowlist",
    });
    const audited = await auditRows("auth.sign_in_failed");
    expect(
      audited.find((r) => (r.meta as { factor?: string }).factor === "second-factor")?.meta,
    ).toMatchObject({
      factor: "second-factor",
      reason: "admin-ip-allowlist",
      breakGlass: true,
    });
  });

  it("[P5-07] the admin IP allowlist applies: off-list, the right credentials are refused and alert", async () => {
    allow.list = "203.0.113.0/24";
    const res = await post(
      "/sign-in/email",
      { email: input.email, password: input.password },
      { "x-forwarded-for": ip() },
    );
    expect(hasSession(res)).toBe(false);
    await until(async () => {
      const rows = await alertRows("auth.break_glass_failed");
      return rows.length >= 1 ? rows : undefined;
    });
  });

  it("[P5-07] H review MED 1: off-list password-step failures share the 15-min window (any password; no quota drain)", async () => {
    allow.list = "203.0.113.0/24";
    for (const password of [`${input.password}x`, "anything at all"]) {
      const res = await post(
        "/sign-in/email",
        { email: input.email, password },
        { "x-forwarded-for": ip() },
      );
      expect(hasSession(res)).toBe(false);
    }
    const audited = await until(async () => {
      const rows = await auditRows("auth.sign_in_failed");
      return rows.length >= 2 ? rows : undefined;
    });
    expect(audited.map((r) => r.meta)).toEqual([
      expect.objectContaining({ factor: "password", reason: "admin-ip-allowlist" }),
      expect.objectContaining({ factor: "password", reason: "admin-ip-allowlist" }),
    ]);
    expect(await alertRows("auth.break_glass_failed")).toHaveLength(1);
    // The next window's alert reports the one folded.
    await limiterRedis().del(breakGlassFailureAlertKey(userId));
    await post(
      "/sign-in/email",
      { email: input.email, password: "a third guess" },
      { "x-forwarded-for": ip() },
    );
    const next = await until(async () => {
      const rows = await alertRows("auth.break_glass_failed");
      return rows.length >= 2 ? rows : undefined;
    });
    expect(
      next.map((r) => (r.payload as { data: { suppressed: number } }).data.suppressed).sort(),
    ).toEqual([0, 1]);
  });
});

describe("[P5-07] break-glass seal, last owner, session (LOW-14, Q7)", () => {
  async function owner() {
    const user = await makeUser({ name: "Olu Owner" });
    await makeAdmin(user.id, "owner");
    return { user, scope: mintAdminScope({ userId: user.id, role: "owner" }) };
  }

  it("[P5-07] the database refuses every change to the row from the web role (moz_app)", async () => {
    const { scope } = await owner();
    for (const q of [
      sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${userId}`,
      sql`UPDATE admin_members SET active = false WHERE user_id = ${userId}`,
    ]) {
      expect(await errorOf(() => withScope(scope, (x) => x.execute(q)))).toEqual({
        code: "42501",
        message: "admin_members_break_glass_sealed",
      });
    }
    const [row] = await db().select().from(adminMembers).where(eq(adminMembers.userId, userId));
    expect(row).toMatchObject({ role: "owner", active: true, breakGlass: true });
  });

  it("[P5-07] ... and from a definer owner with UPDATE rights (moz_admin_team) and the auth role (moz_auth)", async () => {
    const as = (role: string, q: ReturnType<typeof sql>) =>
      errorOf(() =>
        db().transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
          await tx.execute(q);
        }),
      );
    // moz_admin_team may update role/active of any row (its definers do): the seal is what stops it.
    expect(
      await as(
        "moz_admin_team",
        sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${userId}`,
      ),
    ).toEqual({ code: "42501", message: "admin_members_break_glass_sealed" });
    expect(
      await as(
        "moz_admin_team",
        sql`UPDATE admin_members SET active = false WHERE user_id = ${userId}`,
      ),
    ).toEqual({ code: "42501", message: "admin_members_break_glass_sealed" });
    // moz_auth has no write on the table at all.
    expect(
      (
        await as(
          "moz_auth",
          sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${userId}`,
        )
      ).code,
    ).toBe("42501");
    const [row] = await db().select().from(adminMembers).where(eq(adminMembers.userId, userId));
    expect(row).toMatchObject({ role: "owner", active: true, breakGlass: true });
  });

  it("[P5-07] E2 MED-1: the auth role can't delete it or change its email, password, second factor or passkeys", async () => {
    // moz_auth holds INSERT/UPDATE/DELETE on these tables (0009): only the seal trigger stops these.
    const as = (role: "moz_auth" | "moz_erasure", q: ReturnType<typeof sql>) =>
      errorOf(() =>
        db().transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
          await tx.execute(q);
        }),
      );
    const asAuth = (q: ReturnType<typeof sql>) => as("moz_auth", q);
    const sealed = { code: "42501", message: "break_glass_credentials_sealed" };
    const attacks = [
      sql`DELETE FROM users WHERE id = ${userId}`,
      sql`UPDATE users SET two_factor_enabled = false WHERE id = ${userId}`,
      sql`UPDATE accounts SET password = 'not-a-hash' WHERE user_id = ${userId}`,
      sql`DELETE FROM accounts WHERE user_id = ${userId}`,
      sql`INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
          VALUES (gen_random_uuid(), gen_random_uuid()::text, 'google', ${userId}, NULL, now(), now())`,
      sql`UPDATE two_factors SET secret = 'attacker' WHERE user_id = ${userId}`,
      sql`UPDATE two_factors SET backup_codes = 'attacker' WHERE user_id = ${userId}`,
      sql`UPDATE two_factors SET verified = false WHERE user_id = ${userId}`,
      sql`DELETE FROM two_factors WHERE user_id = ${userId}`,
      sql`INSERT INTO two_factors (id, secret, backup_codes, user_id)
          VALUES (gen_random_uuid(), 'attacker', 'attacker', ${userId})`,
      sql`INSERT INTO passkeys (id, public_key, user_id, credential_id, counter, device_type, backed_up)
          VALUES (gen_random_uuid(), 'pk', ${userId}, gen_random_uuid()::text, 0, 'singleDevice', false)`,
    ];
    for (const q of attacks) expect(await asAuth(q)).toEqual(sealed);
    // An address: no grant for the auth role (0151), on any account; the seal stops a role that has one.
    const takeOver = (id: string) =>
      sql`UPDATE users SET email = ${fakeEmail("taken-over")} WHERE id = ${id}`;
    expect(await asAuth(takeOver(userId))).toEqual({ code: "42501" });
    expect(await as("moz_erasure", takeOver(userId))).toEqual(sealed);
    // Moving another user's row onto the break-glass account is refused too.
    const other = await makeUser({ name: "Other user" });
    expect(
      await asAuth(sql`UPDATE passkeys SET user_id = ${userId} WHERE user_id = ${other.id}`),
    ).toEqual({});
    await db().execute(
      sql`INSERT INTO passkeys (id, public_key, user_id, credential_id, counter, device_type, backed_up)
          VALUES (gen_random_uuid(), 'pk', ${other.id}, gen_random_uuid()::text, 0, 'singleDevice', false)`,
    );
    expect(
      await asAuth(sql`UPDATE passkeys SET user_id = ${userId} WHERE user_id = ${other.id}`),
    ).toEqual(sealed);
    // What a sign-in itself writes keeps working: the second-factor failure counter and a display name.
    expect(
      await asAuth(
        sql`UPDATE two_factors SET failed_verification_count = 1, locked_until = NULL WHERE user_id = ${userId}`,
      ),
    ).toEqual({});
    expect(await asAuth(sql`UPDATE users SET name = 'Break-glass' WHERE id = ${userId}`)).toEqual(
      {},
    );
    // Every other account is untouched by the seal.
    expect(await as("moz_erasure", takeOver(other.id))).toEqual({});
    expect(await asAuth(sql`DELETE FROM users WHERE id = ${other.id}`)).toEqual({});
    const [row] = await db().select().from(users).where(eq(users.id, userId));
    expect(row).toMatchObject({ email: input.email.toLowerCase(), twoFactorEnabled: true });
    const [factor] = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
    expect(factor?.verified).toBe(true);
    // The real sign-in still works after all of that (the counter write above is allowed).
    expect(hasSession(await signIn())).toBe(true);
  });

  it("[P5-07] E2 MED-1: every role that can write the sealed tables may run the seal's lookup", async () => {
    const missing = await db().execute<{ role: string }>(sql`
      SELECT DISTINCT g.grantee AS role
        FROM (SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
              UNION ALL
              SELECT grantee, table_name, privilege_type FROM information_schema.column_privileges) g
        JOIN pg_catalog.pg_roles r ON r.rolname = g.grantee
       WHERE g.table_name IN ('users', 'accounts', 'two_factors', 'passkeys')
         AND g.privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
         AND NOT r.rolsuper AND g.grantee <> 'moz_owner'
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables t
                          WHERE t.tablename = g.table_name AND t.tableowner = g.grantee)
         AND NOT has_function_privilege(r.oid, 'public.is_break_glass_user(uuid)', 'EXECUTE')`);
    expect([...missing].map((r) => r.role)).toEqual([]);
  });

  it("[P5-07] the team services refuse a role change, removal or 2FA reset of it; the page lists it sealed", async () => {
    const { scope } = await owner();
    const sessionId = newId();
    const expected = { code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.breakGlass };
    expect(
      await errorOf(() => changeAdminRole(scope, { userId, role: "support", sessionId, ip: ip() })),
    ).toEqual(expected);
    expect(await errorOf(() => removeAdmin(scope, { userId, sessionId, ip: ip() }))).toEqual(
      expected,
    );
    expect(
      await errorOf(() => resetAdminSecondFactor(scope, { userId, sessionId, ip: ip() })),
    ).toEqual(expected);
    const page = await readAdminTeamPage(scope);
    expect(page.members.find((m) => m.userId === userId)).toMatchObject({ breakGlass: true });
  });

  it("[P5-07] it never counts as another owner: the last real owner still can't be demoted", async () => {
    const { user, scope } = await owner();
    const others = (
      await db()
        .select({ id: adminMembers.userId })
        .from(adminMembers)
        .where(
          and(
            eq(adminMembers.role, "owner"),
            eq(adminMembers.active, true),
            eq(adminMembers.breakGlass, false),
          ),
        )
    )
      .map((r) => r.id)
      .filter((id) => id !== user.id);
    await db()
      .update(adminMembers)
      .set({ role: "support" })
      .where(inArray(adminMembers.userId, others));
    try {
      expect(
        await errorOf(() =>
          withScope(scope, (q) =>
            q.execute(sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${user.id}`),
          ),
        ),
      ).toEqual({ code: "23514", message: "admin_members_last_owner" });
    } finally {
      await db()
        .update(adminMembers)
        .set({ role: "owner" })
        .where(inArray(adminMembers.userId, others));
    }
  });

  it("[P5-07] its session ends 30 minutes after sign-in; it is exempt from the owner passkey rule", async () => {
    const now = Date.now();
    expect(await sessionPastRoleLimit(userId, new Date(now - 29 * 60_000), now)).toBe(false);
    expect(await sessionPastRoleLimit(userId, new Date(now - 31 * 60_000), now)).toBe(true);
    const principal = await loadPrincipal({
      userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(now - 5 * 60_000),
      clientIp: "203.0.113.9",
    });
    expect(principal).toMatchObject({ adminRole: "owner", hasPasskey: false, breakGlass: true });
    expect(decideAdminRole(principal, ["owner"], new Date(now))).toMatchObject({ ok: true });
    expect(decideAdminRole(principal, ["owner"], new Date(now + 26 * 60_000))).toEqual({
      ok: false,
      reason: "session_expired",
    });
  });

  it("[P5-07] E2 MED-3: streams close and the account endpoints refuse 30 minutes after sign-in", async () => {
    const created = new Date("2026-12-15T10:00:00Z");
    expect(await streamDeadline(userId, created)).toBe(created.getTime() + 30 * 60_000);
    const res = await signIn();
    const cookie = cookieHeaderFrom(res).get("cookie") ?? "";
    const rename = () =>
      post("/update-user", { name: "Break-glass admin" }, { cookie, "x-forwarded-for": ip() });
    const age = (ms: number) =>
      db()
        .update(sessions)
        .set({ createdAt: new Date(Date.now() - ms) })
        .where(eq(sessions.userId, userId));
    await age(29 * 60_000);
    expect((await rename()).status).toBe(200);
    await age(31 * 60_000);
    expect((await rename()).status).toBe(403);
  });

  it("[P5-07] E2 MED-2: its session can't change its password or second factor (403; hash unchanged)", async () => {
    const cookie = cookieHeaderFrom(await signIn()).get("cookie") ?? "";
    const [before] = await db()
      .select({ password: accounts.password })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
    const as = { cookie, "x-forwarded-for": ip() };
    const change = await post(
      "/change-password",
      { currentPassword: input.password, newPassword: "a-brand-new-long-passphrase-9431" },
      as,
    );
    expect(change.status).toBe(403);
    expect((await post("/two-factor/enable", { password: input.password }, as)).status).toBe(403);
    const [after] = await db()
      .select({ password: accounts.password })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
    expect(after?.password).toBe(before?.password);
    const [factor] = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
    expect(factor?.verified).toBe(true);
  });

  it("[P5-07] E2 LOW-7: it can't open or approve an account recovery (two different people, decision 9)", async () => {
    const bg = mintAdminScope({ userId, role: "owner" });
    const open = await errorOf(() =>
      openAccountRecovery(bg, {
        memberId: "ABC234",
        phone: "07700900123",
        shopId: randomUUID(),
        newEmail: fakeEmail("recovered"),
        ip: ip(),
      }),
    );
    expect(open).toEqual({ code: "FORBIDDEN", message: RECOVERY_MESSAGES.breakGlass });
    const approve = await errorOf(() =>
      approveAccountRecovery(bg, { recoveryId: randomUUID(), sessionId: newId(), ip: ip() }),
    );
    expect(approve).toEqual({ code: "FORBIDDEN", message: RECOVERY_MESSAGES.breakGlass });
    // An ordinary owner reaches the usual checks (an unknown request is "missing").
    const { scope } = await owner();
    const other = await errorOf(() =>
      approveAccountRecovery(scope, { recoveryId: randomUUID(), sessionId: newId(), ip: ip() }),
    );
    expect(other.message).toBe(RECOVERY_MESSAGES.missing);
  });

  it("[P5-14] the database itself refuses it both, past the service; an ordinary owner gets the usual answers", async () => {
    const tries = (scope: ReturnType<typeof mintAdminScope>) => [
      errorOf(() =>
        transaction(scope, (tx) =>
          openRecovery(scope, tx, {
            id: newId(),
            memberId: "ABC234",
            phoneHash: "no-such-phone",
            shopId: randomUUID(),
            newEmail: fakeEmail("recovered"),
            newEmailKey: randomUUID(),
            newEmailMasked: "r•••@example.test",
          }),
        ).then((r) => r.outcome),
      ),
      errorOf(() =>
        transaction(scope, (tx) => approveRecovery(scope, tx, randomUUID())).then((r) => r.outcome),
      ),
    ];
    const bg = mintAdminScope({ userId, role: "owner" });
    expect(await Promise.all(tries(bg))).toEqual([{ code: "42501" }, { code: "42501" }]);
    const { scope } = await owner();
    expect(await Promise.all(tries(scope))).toEqual([{}, {}]);
  });

  it("[P5-07] it can't register a passkey (password + code only)", async () => {
    const res = await signIn();
    const cookie = cookieHeaderFrom(res).get("cookie") ?? "";
    const options = await getAuth().handler(
      new Request(`${ORIGIN}/api/auth/passkey/generate-register-options`, {
        headers: { origin: ORIGIN, cookie, "x-forwarded-for": ip() },
      }),
    );
    expect(options.status).toBe(403);
  });
});
