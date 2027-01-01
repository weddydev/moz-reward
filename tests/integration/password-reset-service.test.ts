import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { PASSWORD_RESET_TURNSTILE_ACTION } from "@/lib/password-reset";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import type * as AdminIp from "@/server/auth/admin-ip";
import { getAuth } from "@/server/auth/auth";
import type * as PasswordHash from "@/server/auth/password";
import {
  completePasswordReset,
  PASSWORD_RESET_LIMITS,
  PASSWORD_RESET_MESSAGES,
  requestPasswordReset,
} from "@/server/auth/password-reset";
import type * as Privileged from "@/server/auth/privileged";
import { beginStaffLogin, STAFF_LOGIN } from "@/server/auth/staff-login";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  adminMembers,
  auditLogs,
  outbox,
  passkeys,
  passwordResets,
  sessions,
  shopStaff,
  twoFactors,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import type * as Breach from "@/server/integrations/breach";
import type * as Email from "@/server/integrations/email";
import { JobDeferral } from "@/server/jobs/defer";
import { HANDLERS } from "@/server/jobs/handlers";
import { sendPasswordChanged } from "@/server/jobs/password-reset-mail";
import { log } from "@/server/log";
import { alertRecipients } from "@/server/ops/alerts";
import { securityAlert } from "@/server/security/alert";
import { inviteTokenHash, newInviteToken } from "@/server/security/invite-token";
import type * as RateLimit from "@/server/security/rate-limit";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import type * as Turnstile from "@/server/security/turnstile";
import { TEST_PASSWORD } from "../fixtures/auth";
import { mailableEmail } from "../fixtures/auth";
import {
  fakeEmail,
  makeAdmin,
  makeBreakGlass,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

/**
 * P5-14 fu-A-pwreset step B (docs/plans/fu-A-pwreset.md): asking for a password link, its mail job, using it, and who is
 * told. The database's own walls: password-reset.test.ts.
 */
const hooks = vi.hoisted(() => ({
  /** What `after()` was given: run by `respond()`, as Next does once the answer is sent. */
  after: [] as (() => Promise<void>)[],
  turnstile: undefined as string | undefined,
  /** What the last security check was asked to match. */
  turnstileExpect: undefined as Turnstile.TurnstileExpect | undefined,
  /** The limiter key prefix for which Redis is "down". */
  downFor: undefined as string | undefined,
  mailDown: false,
  /** Resend answers with this reason; "Brevo" would deliver (to Mailpit). */
  resendFails: undefined as string | undefined,
  offList: false,
  lookups: 0,
  slow: [] as string[],
  /** The breach list can't be reached: the real check with a range API that is down. */
  breachDown: false,
}));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => void hooks.after.push(work),
}));
vi.mock("@/server/security/turnstile", async (importOriginal) => {
  const actual = await importOriginal<typeof Turnstile>();
  return {
    ...actual,
    verifyTurnstile: (...a: Parameters<typeof Turnstile.verifyTurnstile>) => {
      hooks.turnstileExpect = a[2];
      return hooks.turnstile
        ? Promise.resolve({ ok: false, reason: hooks.turnstile })
        : actual.verifyTurnstile(...a);
    },
  };
});
vi.mock("@/server/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimit>();
  const down = actual.createLimiter({
    eval: () => Promise.reject(new Error("Redis is down")),
  } as unknown as Parameters<typeof RateLimit.createLimiter>[0]);
  const isDown = (key: string) => hooks.downFor !== undefined && key.startsWith(hooks.downFor);
  return {
    ...actual,
    limit: (o: Parameters<typeof RateLimit.limit>[0]) =>
      isDown(o.key) ? down(o) : actual.limit(o),
    limitOrThrow: (o: Parameters<typeof RateLimit.limitOrThrow>[0]) =>
      isDown(o.key) ? actual.limitOrThrow(o, down) : actual.limitOrThrow(o),
  };
});
vi.mock("@/server/integrations/email", async (importOriginal) => {
  const actual = await importOriginal<typeof Email>();
  return {
    ...actual,
    sendEmail: (...a: Parameters<typeof Email.sendEmail>) => {
      if (hooks.mailDown) return Promise.reject(new Error("provider down"));
      const why = hooks.resendFails;
      if (!why) return actual.sendEmail(...a);
      const failure = new actual.EmailProviderError("resend", why);
      return actual.createEmailSender(
        { name: "resend", provider: { send: () => Promise.reject(failure) } },
        { name: "brevo", provider: actual.emailProvider("smtp") },
      )(...a);
    },
  };
});
vi.mock("@/server/auth/privileged", async (importOriginal) => {
  const actual = await importOriginal<typeof Privileged>();
  return {
    ...actual,
    privilegedUserByEmail: (email: string) => {
      hooks.lookups += 1;
      return actual.privilegedUserByEmail(email);
    },
  };
});
vi.mock("@/server/auth/admin-ip", async (importOriginal) => {
  const actual = await importOriginal<typeof AdminIp>();
  return {
    ...actual,
    offList: (h: Headers | null) => (hooks.offList ? { ip: "203.0.113.9" } : actual.offList(h)),
  };
});
vi.mock("@/server/integrations/breach", async (importOriginal) => {
  const actual = await importOriginal<typeof Breach>();
  return {
    ...actual,
    checkBreachedPassword: (p: string) => {
      hooks.slow.push("breach");
      if (hooks.breachDown) {
        const down = () => Promise.reject(new Error("range API is down (test)"));
        return actual.createBreachChecker({ fetch: down })(p);
      }
      return actual.checkBreachedPassword(p);
    },
  };
});
vi.mock("@/server/auth/password", async (importOriginal) => {
  const actual = await importOriginal<typeof PasswordHash>();
  return {
    ...actual,
    hashPassword: (p: string) => {
      hooks.slow.push("argon2");
      return actual.hashPassword(p);
    },
  };
});
vi.mock("@/server/security/alert", () => ({ securityAlert: vi.fn(), opsAlert: vi.fn() }));

const NEW_PASSWORD = "a-brand-new-long-password-7";
/** Limits key IPv6 by its /64 and outlive a run: a random address each time. */
const newIp = () => `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}::1`;
const pastTheGuard = (change: SQL) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });

beforeEach(async () => {
  hooks.after.length = 0;
  hooks.turnstile = undefined;
  hooks.downFor = undefined;
  hooks.mailDown = false;
  hooks.resendFails = undefined;
  hooks.offList = false;
  hooks.breachDown = false;
  hooks.lookups = 0;
  hooks.slow.length = 0;
  vi.mocked(securityAlert).mockClear();
  // The platform's caps count 24 h: earlier tests' links become older ones.
  await pastTheGuard(sql`UPDATE password_resets SET created_at = created_at - interval '2 days'`);
  await limiterRedis().del(limiterKey("password-reset-refused:all"));
});

// ── People ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}
async function member(role: "owner" | "staff" = "staff", totp = true, email = fakeEmail("user")) {
  const shop = await makeShop({ name: `Kettle ${newId().slice(-8)}` });
  const owner = role === "staff" ? await makeUser({ name: "Olivia Owner" }) : null;
  if (owner) await makeStaff(shop.id, owner.id, "owner");
  const user = await makeUser({ name: "Sam Staff", email });
  await makeStaff(shop.id, user.id, role);
  if (totp) await withTotp(user.id);
  return { shop, owner, user };
}
async function admin(role: "owner" | "support" = "owner") {
  const user = await makeUser({ name: "Ada Admin" });
  await makeAdmin(user.id, role);
  await withTotp(user.id);
  return user;
}

// ── Asking ──────────────────────────────────────────────────────────────────────────────────────────────────────
const ask = (email: string, over: { ip?: string; turnstileToken?: string | null } = {}) =>
  requestPasswordReset({
    email,
    ip: newIp(),
    turnstileToken: TURNSTILE_BYPASS_TOKEN,
    ...over,
  });
/** What Next does once the answer is on its way. */
const respond = async () => {
  for (const work of hooks.after.splice(0)) await work();
};
const askAndRespond = async (email: string) => {
  const answer = await ask(email);
  await respond();
  return answer;
};
const codeOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return "OK";
};

type Row = typeof outbox.$inferSelect;
const dataOf = (r: Row) => (r.payload as { data: Record<string, unknown> }).data;
/** This person's outbox rows, by job. */
const queued = async (userId: string, jobName?: string) =>
  (
    await db()
      .select()
      .from(outbox)
      .where(sql`${outbox.payload}::text LIKE ${`%${userId}%`}`)
      .orderBy(outbox.createdAt)
  ).filter((r) => !jobName || r.jobName === jobName);
const audits = (userId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.entityId, userId), sql`${auditLogs.action} LIKE 'auth.password_reset%'`),
    )
    .orderBy(auditLogs.at);
const resets = (userId: string) =>
  db()
    .select()
    .from(passwordResets)
    .where(eq(passwordResets.userId, userId))
    .orderBy(passwordResets.createdAt);

/** Runs one queued job as the worker would. */
const run = (r: Row, attemptsMade = 0) => {
  const handler = (
    HANDLERS.email as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  )[r.jobName];
  if (!handler) throw new Error(`no handler for ${r.jobName}`);
  const job = { timestamp: Date.now(), attemptsMade, opts: { attempts: 3 } };
  return handler(dataOf(r), job, { scope: null });
};
const tokenIn = (text: string) => /#([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? "";
/** A mailed, usable link of this person's own. */
async function mailedLink(user: { id: string; email: string }) {
  await askAndRespond(user.email);
  const job = (await queued(user.id, "password-reset-link")).at(-1);
  if (!job) throw new Error("no link queued");
  await run(job);
  const mail = await latestEmailTo(user.email, { subject: "Choose a new password" });
  return { token: tokenIn(mail.text), mail, job };
}
const use = (token: string, over: { password?: string; ip?: string } = {}) =>
  completePasswordReset({ token, password: NEW_PASSWORD, ip: newIp(), headers: null, ...over });

describe("[P5-14] asking for a password link", () => {
  it("answers before anything is looked up; then one link, its mail and its audit row, ids only", async () => {
    const { user } = await member();
    const answer = await ask(`  ${user.email.toUpperCase()} `);
    expect(answer).toEqual({ requested: true });
    expect(hooks.lookups).toBe(0);
    expect(await resets(user.id)).toHaveLength(0);
    expect(hooks.after).toHaveLength(1);
    await respond();
    expect(hooks.lookups).toBe(1);
    const [row] = await resets(user.id);
    expect(row).toMatchObject({ channel: "self", tokenHash: null, mailedAt: null });
    const jobs = await queued(user.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ jobName: "password-reset-link", scopeKind: "auth" });
    expect(dataOf(jobs[0] as Row)).toEqual({ resetId: row?.id, userId: user.id });
    const [audit, ...more] = await audits(user.id);
    expect(more).toHaveLength(0);
    expect(audit).toMatchObject({
      action: "auth.password_reset_requested",
      actorId: null,
      entity: "user",
      meta: { resetId: row?.id },
    });
    expect(JSON.stringify(audit)).not.toContain(user.email);
  });

  it("the same answer for every address; nothing at all for an unknown one or a customer", async () => {
    const known = (await member()).user;
    const customer = await makeUser({ password: null });
    const boss = await admin();
    const blocked = (await member()).user;
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    const spent = (await member()).user;
    await db()
      .insert(passwordResets)
      .values(
        Array.from({ length: 10 }, () => ({
          id: newId(),
          userId: spent.id,
          channel: "self" as const,
        })),
      );
    const unknown = fakeEmail("nobody");
    const answers = [];
    for (const email of [known, customer, boss, blocked, spent, { email: unknown }].map(
      (u) => u.email,
    ))
      answers.push(await ask(email));
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(hooks.lookups).toBe(0);
    await respond();
    expect(await resets(customer.id)).toHaveLength(0);
    expect(await queued(customer.id)).toHaveLength(0);
    expect(await audits(customer.id)).toHaveLength(0);
    expect((await audits(blocked.id))[0]?.meta).toEqual({ reason: "unavailable" });
    expect((await audits(spent.id))[0]?.meta).toEqual({ reason: "limited" });
    expect(await queued(blocked.id)).toHaveLength(0);
    expect(await queued(spent.id)).toHaveLength(0);
  });

  it("an admin, someone without two-step, or with a recent two-step reset is told why, once a day", async () => {
    const boss = await admin();
    const bare = (await member("staff", false)).user;
    const recent = await member();
    await pastTheGuard(sql`
      INSERT INTO staff_invites (id, shop_id, email, role, kind, target_user_id, token_hash, expires_at, revoked_at)
      VALUES (${newId()}::uuid, ${recent.shop.id}::uuid, ${recent.user.email.toLowerCase()}, 'staff', 'reenrol',
              ${recent.user.id}::uuid, ${newInviteToken().hash}, now(), now())`);
    for (const [user, reason, words] of [
      [boss, "admin", "Ask another admin owner"],
      [bare, "no_factor", "no two-step verification"],
      [recent.user, "two_step_recent", "3 days"],
    ] as const) {
      await askAndRespond(user.email);
      await askAndRespond(user.email);
      expect(
        (await audits(user.id)).map((a) => [a.action, a.meta]),
        reason,
      ).toEqual([
        ["auth.password_reset_refused", { reason }],
        ["auth.password_reset_refused", { reason }],
      ]);
      expect(await resets(user.id)).toHaveLength(0);
      const jobs = await queued(user.id);
      expect(
        jobs.map((j) => [j.jobName, dataOf(j)]),
        reason,
      ).toEqual([["password-reset-refused", { userId: user.id, reason }]]);
      await run(jobs[0] as Row);
      const mail = await latestEmailTo(user.email);
      expect(mail.subject).toBe("We couldn't send you a password link");
      expect(mail.text).toContain(words);
      expect(mail.text).not.toContain("/staff/reset-password");
    }
  });

  it("a removed admin, the break-glass account and someone without a password get no mail; each is on record", async () => {
    const removed = await admin("support");
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, removed.id));
    const sealed = await makeUser();
    await makeBreakGlass(sealed.id);
    const bare = (await member()).user;
    await db().delete(accounts).where(eq(accounts.userId, bare.id));
    for (const [id, reason] of [
      [removed.id, "removed_admin"],
      [sealed.id, "break_glass"],
      [bare.id, "no_password"],
    ] as const) {
      const [u] = await db().select().from(users).where(eq(users.id, id));
      await askAndRespond(u?.email ?? "");
      expect(
        (await audits(id)).map((a) => [a.action, a.meta]),
        reason,
      ).toEqual([["auth.password_reset_refused", { reason }]]);
      expect(await queued(id), reason).toHaveLength(0);
    }
  });

  it("at most 20 of those mails a day in all, and none while the counter is down", async () => {
    const mails = async () => {
      const { user } = await member("staff", false);
      await askAndRespond(user.email);
      return (await queued(user.id)).length;
    };
    hooks.downFor = "password-reset-refused";
    expect(await mails()).toBe(0);
    hooks.downFor = undefined;
    const now = Date.now();
    await limiterRedis().zadd(
      limiterKey("password-reset-refused:all"),
      ...Array.from({ length: 19 }, (_, i) => [now - i, `seed-${i}`]).flat(),
    );
    expect(await mails()).toBe(1);
    expect(await mails()).toBe(0);
  });

  it("the developers hear of the 40th link in a day, of every 20th after it, and under a kind of its own that the 100th was the last", async () => {
    const filler = (await member()).user;
    const fill = (n: number) =>
      db()
        .insert(passwordResets)
        .values(
          Array.from({ length: n }, () => ({
            id: newId(),
            userId: filler.id,
            channel: "self" as const,
          })),
        );
    const once = async () => {
      const { user } = await member();
      await askAndRespond(user.email);
      return user;
    };
    // Its own kind: alerts of one kind are folded together and capped, so "they have stopped" could be lost in the rest.
    const at40 = ["auth.password_reset_volume", { last24h: 40 }];
    const at100 = ["auth.password_reset_stopped", { last24h: 100 }];
    await fill(38);
    await once();
    expect(securityAlert).not.toHaveBeenCalled();
    await once();
    await once();
    expect(vi.mocked(securityAlert).mock.calls).toEqual([at40]);
    await fill(58);
    await once();
    expect(vi.mocked(securityAlert).mock.calls).toEqual([at40, at100]);
    // The 101st: no link, on record, and no flood of alerts either.
    const late = await once();
    expect((await audits(late.id))[0]?.meta).toEqual({ reason: "capped" });
    expect(await queued(late.id)).toHaveLength(0);
    expect(securityAlert).toHaveBeenCalledTimes(2);
  });
});

describe("[P5-14] asking: the security check and the limits, all closed when in doubt", () => {
  /** Nothing may run after a refused request. */
  const refused = async (run: () => Promise<unknown>) => {
    const before = hooks.after.length;
    const code = await codeOf(run);
    if (code !== "OK") expect(hooks.after).toHaveLength(before);
    return code;
  };

  it("no Turnstile answer is refused; Cloudflare down or not set up is 503", async () => {
    const email = fakeEmail("human");
    expect(await refused(() => ask(email, { turnstileToken: null }))).toBe("VALIDATION");
    // An answer solved for another form doesn't count; the page's widget names the same action.
    expect(hooks.turnstileExpect).toEqual({ action: PASSWORD_RESET_TURNSTILE_ACTION });
    for (const reason of ["unavailable", "http-503", "not-configured"]) {
      hooks.turnstile = reason;
      expect(await refused(() => ask(email)), reason).toBe("UNAVAILABLE");
    }
  });

  it("Redis down is 503 at every limit", async () => {
    for (const prefix of [
      "password-reset-hour",
      "password-reset-day",
      "password-reset-source",
      "password-reset-address",
    ]) {
      hooks.downFor = prefix;
      expect(await refused(() => ask(fakeEmail("down"))), prefix).toBe("UNAVAILABLE");
    }
  });

  it("10 an hour and 20 a day from one network; an unknown one shares a strict bucket", async () => {
    const ip = newIp();
    for (let i = 0; i < PASSWORD_RESET_LIMITS.ipHour.max; i++)
      expect(await refused(() => ask(fakeEmail(`h${i}`), { ip }))).toBe("OK");
    expect(await refused(() => ask(fakeEmail("h10"), { ip }))).toBe("RATE_LIMITED");

    const day = newIp();
    const hoursAgo = Date.now() - 2 * 3_600_000;
    await limiterRedis().zadd(
      limiterKey(ipKey("password-reset-day", day)),
      ...Array.from({ length: 19 }, (_, i) => [hoursAgo + i, `seed-${i}`]).flat(),
    );
    expect(await refused(() => ask(fakeEmail("d19"), { ip: day }))).toBe("OK");
    expect(await refused(() => ask(fakeEmail("d20"), { ip: day }))).toBe("RATE_LIMITED");

    await limiterRedis().del(
      limiterKey(ipKey("password-reset-hour", UNKNOWN_IP)),
      limiterKey(ipKey("password-reset-day", UNKNOWN_IP)),
    );
    const from = { ip: UNKNOWN_IP };
    for (let i = 0; i < 2; i++)
      expect(await refused(() => ask(fakeEmail(`u${i}`), from))).toBe("OK");
    expect(await refused(() => ask(fakeEmail("u2"), from))).toBe("RATE_LIMITED");
  });

  it("3 an hour for one address from one network, 10 a day in all, known or not, however it is typed", async () => {
    const email = fakeEmail("target");
    const ip = newIp();
    for (let i = 0; i < 3; i++) expect(await refused(() => ask(email, { ip }))).toBe("OK");
    expect(await refused(() => ask(` ${email.toUpperCase()}`, { ip }))).toBe("RATE_LIMITED");
    for (let i = 3; i < 10; i++) expect(await refused(() => ask(email))).toBe("OK");
    expect(await refused(() => ask(email))).toBe("RATE_LIMITED");
  });
});

describe("[P5-14] the link's mail", () => {
  it("the token is made when it is mailed, sits after the #, and is nowhere else; `sent` follows the provider", async () => {
    const { user } = await member();
    const said = ["info", "warn", "error"] as const;
    const spies = said.map((level) => vi.spyOn(log(), level));
    const { token, mail, job } = await mailedLink(user);
    expect(token).toHaveLength(43);
    expect(mail.text).toContain(`${env().APP_URL}/staff/reset-password#${token}`);
    expect(mail.text).not.toMatch(/https?:\S+\?/);
    expect(mail.text).toContain("use the newest");
    const [row] = await resets(user.id);
    expect(row?.tokenHash).toBe(inviteTokenHash(token));
    expect(row?.mailedAt).not.toBeNull();
    const trail = await audits(user.id);
    expect(trail.map((a) => a.action)).toEqual([
      "auth.password_reset_requested",
      "auth.password_reset_link_made",
      "auth.password_reset_link_sent",
    ]);
    for (const a of trail) expect(a.meta).toEqual({ resetId: row?.id });
    const seen = JSON.stringify([trail, await queued(user.id), spies.map((s) => s.mock.calls)]);
    expect(seen).not.toContain(token);
    expect(seen).not.toContain(inviteTokenHash(token));
    expect(seen).not.toContain(user.email);
    // The job again (a retry after it had finished): nothing more goes out and the link stays.
    expect(await run(job)).toBe("skipped");
    expect((await resets(user.id))[0]?.tokenHash).toBe(inviteTokenHash(token));
    expect(await countEmailsTo(user.email)).toBe(1);

    // Used, then tried again: neither the token, the address nor the password is written anywhere.
    await use(token);
    expect(await codeOf(() => use(token))).toBe("NOT_FOUND");
    const after = [await audits(user.id), await queued(user.id), spies.map((s) => s.mock.calls)];
    expect((after[0] as unknown[]).length).toBe(5);
    for (const secret of [token, inviteTokenHash(token), user.email, NEW_PASSWORD])
      expect(JSON.stringify(after)).not.toContain(secret);
  });

  it("the provider fails: no `sent`, and the older link still works; the retry's new token replaces the lost one", async () => {
    const { user } = await member();
    const old = await mailedLink(user);
    await askAndRespond(user.email);
    const job = (await queued(user.id, "password-reset-link")).at(-1) as Row;
    hooks.mailDown = true;
    await expect(run(job)).rejects.toThrow("provider down");
    const id = dataOf(job).resetId;
    const trail = async () =>
      (await audits(user.id))
        .filter((a) => (a.meta as { resetId?: string }).resetId === id)
        .map((a) => a.action.replace("auth.password_reset_", ""));
    expect(await trail()).toEqual(["requested", "link_made"]);
    const [first, second] = await resets(user.id);
    expect(first).toMatchObject({ revokedAt: null });
    expect(second).toMatchObject({ mailedAt: null });
    hooks.mailDown = false;
    expect(await run(job)).toBe("sent");
    expect(await trail()).toEqual(["requested", "link_made", "link_made", "link_sent"]);
    const [ended, live] = await resets(user.id);
    expect(ended?.revokedAt).not.toBeNull();
    expect(live?.tokenHash).not.toBe(second?.tokenHash);
    expect(await codeOf(() => use(old.token))).toBe("NOT_FOUND");
  });

  it.each(["http-500", "http-429"])(
    "Resend fails (%s): nothing goes through Brevo, the asker's answer is the same, and a retry sends a fresh link",
    async (why) => {
      const { user } = await member("staff", true, mailableEmail("resend-fails"));
      const spies = (["info", "warn", "error"] as const).map((level) => vi.spyOn(log(), level));
      hooks.resendFails = why;
      expect(await askAndRespond(user.email)).toEqual(await askAndRespond(fakeEmail("nobody")));
      const [job] = await queued(user.id, "password-reset-link");
      const failed = await run(job as Row).catch((err: unknown) => err);
      expect((failed as Error).message).toBe(`resend: ${why}`);
      // The last quick try: the job waits instead of ending (password-link-retry.test.ts has the waits).
      await expect(run(job as Row, 2)).rejects.toBeInstanceOf(JobDeferral);
      expect(await countEmailsTo(user.email)).toBe(0);
      const [lost] = await resets(user.id);
      expect(lost).toMatchObject({ mailedAt: null });
      const seen = JSON.stringify([
        String(failed),
        await audits(user.id),
        spies.map((s) => s.mock.calls),
      ]);
      expect(seen).not.toContain(user.email);
      expect(seen).not.toContain(lost?.tokenHash);
      expect(seen).not.toContain("/staff/reset-password");
      // Mail with no private link in it keeps the failover.
      expect(await sendPasswordChanged(user.id)).toBe("sent");
      expect(await countEmailsTo(user.email)).toBe(1);

      hooks.resendFails = undefined;
      expect(await run(job as Row)).toBe("sent");
      const mail = await latestEmailTo(user.email, { subject: "Choose a new password" });
      expect(inviteTokenHash(tokenIn(mail.text))).toBe((await resets(user.id))[0]?.tokenHash);
      expect(await codeOf(() => use(tokenIn(mail.text)))).toBe("OK");
    },
  );

  it("someone who may no longer have one, or over 2 h late: nothing is mailed, and it is on record", async () => {
    for (const [change, reason] of [
      [
        (id: string) => db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, id)),
        "unavailable",
      ],
      [
        (id: string) =>
          pastTheGuard(
            sql`UPDATE password_resets SET created_at = now() - interval '121 minutes' WHERE user_id = ${id}::uuid`,
          ),
        "late",
      ],
    ] as const) {
      const { user } = await member();
      await askAndRespond(user.email);
      await change(user.id);
      const [job] = await queued(user.id);
      if (reason === "late") await expect(run(job as Row)).rejects.toThrow("nothing mailed");
      else expect(await run(job as Row)).toBe("skipped");
      expect((await audits(user.id)).at(-1), reason).toMatchObject({
        action: "auth.password_reset_refused",
        meta: { reason, resetId: dataOf(job as Row).resetId },
      });
      expect(await countEmailsTo(user.email)).toBe(0);
    }
  });
});

describe("[P5-14] choosing the new password", () => {
  const signIn = (email: string, password: string) =>
    getAuth().handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      }),
    );

  it("the new password works and still needs the code, the old one doesn't; sessions end, the factors stay", async () => {
    const { shop, user, owner } = await member();
    const session = newId();
    await db()
      .insert(sessions)
      .values({
        id: session,
        userId: user.id,
        token: newId(),
        expiresAt: new Date(Date.now() + 1e7),
      });
    const kept = async () => [
      await db().select().from(twoFactors).where(eq(twoFactors.userId, user.id)),
      await db().select().from(passkeys).where(eq(passkeys.userId, user.id)),
      await db().select().from(shopStaff).where(eq(shopStaff.userId, user.id)),
    ];
    const before = await kept();
    const { token } = await mailedLink(user);
    expect(await use(token)).toEqual({ changed: true });
    expect(await kept()).toEqual(before);
    expect(await db().select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);

    expect((await signIn(user.email, TEST_PASSWORD)).status).toBe(401);
    const again = await signIn(user.email, NEW_PASSWORD);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ twoFactorRedirect: true });
    expect(await db().select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);

    const [row] = await resets(user.id);
    expect((await audits(user.id)).at(-1)).toMatchObject({
      action: "auth.password_reset_completed",
      actorId: null,
      meta: { resetId: row?.id, channel: "self", role: "staff" },
    });
    // The person and the shop's other owner; a staff member's needs no alert to the developers.
    const jobs = (await queued(user.id)).filter((j) => j.jobName !== "password-reset-link");
    expect(jobs.map((j) => [j.jobName, dataOf(j)])).toEqual(
      expect.arrayContaining([
        ["password-changed", { userId: user.id }],
        ["password-changed-notice", { ownerId: owner?.id, shopId: shop.id, userId: user.id }],
      ]),
    );
    expect(jobs).toHaveLength(2);
  });

  it("every dead link has one answer, before the breach check and Argon2: malformed, unknown, used, expired, blocked since", async () => {
    const spent = (await member()).user;
    const used = await mailedLink(spent);
    await use(used.token);
    const late = (await member()).user;
    const expired = await mailedLink(late);
    await pastTheGuard(
      sql`UPDATE password_resets SET expires_at = now() WHERE user_id = ${late.id}::uuid`,
    );
    const gone = (await member()).user;
    const blocked = await mailedLink(gone);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, gone.id));
    hooks.slow.length = 0;
    const answers = [];
    for (const token of [
      "not-a-token",
      newInviteToken().token,
      used.token,
      expired.token,
      blocked.token,
    ]) {
      // Too short as well: the link comes first, so the answer never says a dead link was once a real one.
      const err = await use(token, { password: "short" }).catch((e: unknown) => e);
      answers.push(isAppError(err) ? [err.code, err.message] : err);
    }
    expect(answers).toEqual(Array(5).fill(["NOT_FOUND", PASSWORD_RESET_MESSAGES.dead]));
    expect(hooks.slow).toEqual([]);
    // Rule 10: the reason is on record for a link that was once somebody's (ids only), and nowhere else.
    for (const [user, reason] of [
      [spent, "used"],
      [late, "expired"],
      [gone, "unavailable"],
    ] as const) {
      const last = (await audits(user.id)).at(-1);
      expect(last?.action, reason).toBe("auth.password_reset_refused");
      expect(last?.meta, reason).toEqual({ reason, resetId: (await resets(user.id))[0]?.id });
    }
  });

  it("11 or 129 characters or a breached password: said so, and the link still works", async () => {
    const { user } = await member();
    const { token } = await mailedLink(user);
    hooks.slow.length = 0;
    for (const password of ["x".repeat(11), "x".repeat(129)]) {
      await expect(use(token, { password })).rejects.toMatchObject({
        code: "VALIDATION",
        fieldErrors: { password: [expect.stringContaining("12 and 128")] },
      });
    }
    expect(hooks.slow).toEqual([]);
    await expect(use(token, { password: "password123456" })).rejects.toMatchObject({
      code: "VALIDATION",
      fieldErrors: { password: [expect.stringContaining("data breach")] },
    });
    expect(hooks.slow).toEqual(["breach"]);
    expect(await use(token)).toEqual({ changed: true });
  });

  it("the breach list can't be reached: the password is allowed, as for an invite", async () => {
    const { user } = await member();
    const { token } = await mailedLink(user);
    hooks.breachDown = true;
    expect(await use(token)).toEqual({ changed: true });
  });

  it("two at once: one changes it, the other gets the dead-link answer", async () => {
    const { user } = await member();
    const { token } = await mailedLink(user);
    const codes = await Promise.all([
      codeOf(() => use(token)),
      codeOf(() => use(token, { password: `${NEW_PASSWORD}-b` })),
    ]);
    expect(codes.sort()).toEqual(["NOT_FOUND", "OK"]);
    expect(await queued(user.id, "password-changed")).toHaveLength(1);
  });

  it("this address's failed sign-ins are forgotten, for the account and for this network", async () => {
    const { user } = await member();
    const { token } = await mailedLink(user);
    const ip = newIp();
    const attempt = () => beginStaffLogin({ email: user.email, ip });
    for (let i = 0; i < STAFF_LOGIN.password.lockAfter; i++)
      expect((await attempt()).ok).toBe(true);
    expect((await attempt()).ok).toBe(false);
    await use(token, { ip });
    expect((await attempt()).ok).toBe(true);
  });

  it("10 tries in 10 minutes from one network, and 503 without Redis", async () => {
    const ip = newIp();
    const dead = newInviteToken().token;
    for (let i = 0; i < PASSWORD_RESET_LIMITS.use.max; i++)
      expect(await codeOf(() => use(dead, { ip }))).toBe("NOT_FOUND");
    expect(await codeOf(() => use(dead, { ip }))).toBe("RATE_LIMITED");
    hooks.downFor = "password-reset-use";
    expect(await codeOf(() => use(dead))).toBe("UNAVAILABLE");
  });

  it("an admin's link outside the admin network is dead there, on record and alerted; inside it works", async () => {
    const boss = await admin();
    const target = await admin("support");
    const resetId = newId();
    const { token, hash } = newInviteToken();
    // An admin owner's link, by hand; through its button: password-link.test.ts.
    await db()
      .insert(passwordResets)
      .values({
        id: resetId,
        userId: target.id,
        channel: "admin",
        requestedBy: boss.id,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + 1_800_000),
        mailedAt: new Date(),
      });
    hooks.offList = true;
    await expect(use(token)).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: PASSWORD_RESET_MESSAGES.dead,
    });
    expect((await audits(target.id)).at(-1)).toMatchObject({
      action: "auth.password_reset_refused",
      meta: { resetId, reason: "network" },
    });
    expect(securityAlert).toHaveBeenCalledWith(
      "auth.admin_ip_denied",
      expect.objectContaining({ userId: target.id, where: "reset" }),
    );
    hooks.offList = false;
    expect(await use(token)).toEqual({ changed: true });
    expect((await audits(target.id)).at(-1)?.meta).toEqual({
      resetId,
      channel: "admin",
      role: "admin",
    });
    const names = (await queued(target.id)).map((j) => j.jobName).sort();
    expect(names).toEqual(["password-changed", "password-changed-alert"]);
    // The other admin owners, one job each, holding who it is for (never the person it is about).
    const [told, ...more] = await queued(boss.id, "password-changed-owner-notice");
    expect(more).toEqual([]);
    expect(dataOf(told as Row)).toEqual({ ownerId: boss.id });
    await db().update(adminMembers).set({ active: false }).where(eq(adminMembers.userId, boss.id));
    expect(await run(told as Row)).toBe("sent");
    expect((await latestEmailTo(boss.email)).subject).toBe(
      "An admin's password was changed with an emailed link",
    );
  });
});

describe("[P5-14] the library's own reset stays shut", () => {
  it("its endpoints answer 404, and a customer never gains a password", async () => {
    const customer = await makeUser({ password: null });
    const { user } = await member();
    const post = (path: string, body: object) =>
      getAuth().handler(
        new Request(`http://localhost:3000/api/auth${path}`, {
          method: "POST",
          headers: { origin: "http://localhost:3000", "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    for (const { email } of [customer, user]) {
      expect((await post("/request-password-reset", { email })).status).toBe(404);
    }
    const { token } = await mailedLink(user);
    expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(404);
    // An account that turned into a customer's after the link was mailed: used, it changes nothing.
    await db().delete(accounts).where(eq(accounts.userId, user.id));
    expect(await codeOf(() => use(token))).toBe("NOT_FOUND");
    await askAndRespond(customer.email);
    for (const { id } of [customer, user])
      expect(await db().select().from(accounts).where(eq(accounts.userId, id))).toHaveLength(0);
  });
});

describe("[P5-14] who is told that a password was changed", () => {
  it("the person; the other owners, each naming only their own shop; the other admin owners; the developers", async () => {
    const { shop, user } = await member("owner");
    const partner = await makeUser({ name: "Pat Partner" });
    await makeStaff(shop.id, partner.id, "owner");
    const second = await makeShop({ name: `Second ${newId().slice(-8)}` });
    const stranger = await makeUser({ name: "Olive Other" });
    await makeStaff(second.id, stranger.id, "owner");
    await makeStaff(second.id, user.id, "staff");
    const { token } = await mailedLink(user);
    await use(token);
    const jobs = (await queued(user.id)).filter((j) => j.jobName.startsWith("password-changed"));
    expect(jobs.map((j) => j.jobName).sort()).toEqual([
      "password-changed",
      "password-changed-alert",
      "password-changed-notice",
      "password-changed-notice",
    ]);
    for (const job of jobs) await run(job);

    const own = await latestEmailTo(user.email, { subject: "password was changed" });
    expect(own.text).toContain("Not you?");
    expect(own.text).not.toContain("#");
    for (const [reader, theirs, other] of [
      [partner, shop, second],
      [stranger, second, shop],
    ] as const) {
      const mail = await latestEmailTo(reader.email);
      expect(mail.subject).toContain("password was changed");
      expect(mail.text).toContain(theirs.name);
      expect(mail.text).not.toContain(other.name);
      expect(mail.text).toContain("Sam");
      expect(mail.text).not.toContain("Sam Staff");
      expect(mail.text).not.toContain(user.email);
      expect(mail.text).not.toContain("#");
    }
    const alert = await latestEmailTo(alertRecipients()[0] ?? "", {
      subject: "auth.password_reset",
    });
    expect(alert.text).toContain(user.id);
    expect(alert.text).not.toContain(user.email);
  });

  it("no longer an owner when the notice goes: nothing for them", async () => {
    const { user, owner, shop } = await member();
    const { token } = await mailedLink(user);
    await use(token);
    await db()
      .update(users)
      .set({ erasedAt: new Date() })
      .where(inArray(users.id, [owner?.id ?? ""]));
    const [notice] = await queued(user.id, "password-changed-notice");
    expect(dataOf(notice as Row).shopId).toBe(shop.id);
    expect(await run(notice as Row)).toBe("skipped");
    expect(await countEmailsTo(owner?.email ?? "")).toBe(0);
  });

  it("a job the release before queued: another admin owner hears of an admin's", async () => {
    const other = await admin();
    await run({
      jobName: "password-changed-owner-alert",
      payload: { data: { exceptUserId: newId() } },
    } as unknown as Row);
    const mail = await latestEmailTo(other.email);
    expect(mail.subject).toBe("An admin's password was changed with an emailed link");
  });
});
