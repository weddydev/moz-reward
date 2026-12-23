import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { clearAgeRefusalAction, confirmAdultAction } from "@/features/age/actions";
import { type YearMonth, londonYearMonth } from "@/lib/age";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintAdminScope, mintCustomerScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { ageRefusals, auditLogs, customerProfiles, featureFlags, users } from "@/server/db/schema";
import { memberAcceptsMarketing } from "@/server/repos/marketing";
import { ratelimitRedis, UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import {
  AGE_MESSAGES,
  clearAgeRefusal,
  readAdminAgeCheck,
  readOwnAge,
} from "@/server/services/age";
import { loadOfferDetail } from "@/server/services/offers-feed";
import { reviewHelpFor } from "@/server/services/review-help";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-03] step C (plan docs/phases/P4-03-plan.md §4, §9 MUST 5–8, SHOULD 3; D2, D4, D5, D7): the 18+ confirmation
 * through `confirmAdultAction` (customer only, 10 an hour, fails closed; never returns or stores the month and year),
 * support's audited read and clear of an under-18 answer, and the consumers the same flag unlocks. The definer's own
 * rules (boundaries, lock, invalid answers, RLS, retention, erasure, no birth column) are in reveals-age-db.test.ts.
 */

const DAY = 86_400_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The month `back` years and `plus` months from this London month. */
function monthFrom(back: number, plus = 0): YearMonth {
  const now = londonYearMonth(new Date());
  const total = (now.year - back) * 12 + (now.month - 1) + plus;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
}

async function customer() {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  const principal = await loadPrincipal({
    userId: u.id,
    mfaVerified: false,
    sessionCreatedAt: new Date(),
  });
  return { id: u.id, principal, scope: mintCustomerScope({ userId: u.id }) };
}

async function admin(role: AdminScope["role"]) {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

const as = <T>(c: { principal: Awaited<ReturnType<typeof loadPrincipal>> }, fn: () => Promise<T>) =>
  runAsPrincipal(c.principal, fn);

const profile = async (id: string) =>
  (await db().select().from(customerProfiles).where(eq(customerProfiles.userId, id)))[0];
const refusal = async (id: string) =>
  (await db().select().from(ageRefusals).where(eq(ageRefusals.userId, id)))[0];
const auditsOf = (id: string) =>
  db()
    .select({ action: auditLogs.action, meta: auditLogs.meta })
    .from(auditLogs)
    .where(eq(auditLogs.entityId, id));

describe("[P4-03] confirmAdultAction", () => {
  it("18 years ago this month confirms; the answer is never echoed, stored or audited; a repeat is `already`", async () => {
    const c = await customer();
    const born = monthFrom(18);
    const r = await as(c, () => confirmAdultAction(born));
    expect(r).toEqual({ ok: true, data: { outcome: "confirmed" } });
    expect(await profile(c.id)).toMatchObject({ isAdultConfirmed: true });
    expect((await profile(c.id))?.adultConfirmedAt).toBeInstanceOf(Date);
    expect(await as(c, () => confirmAdultAction(monthFrom(30)))).toEqual({
      ok: true,
      data: { outcome: "already" },
    });
    const audits = JSON.stringify(await auditsOf(c.id));
    expect(audits).not.toContain(String(born.year));
  });

  it("the month after is under 18: the refusal date only, then locked for any answer; under 13 told apart", async () => {
    const c = await customer();
    expect(await as(c, () => confirmAdultAction(monthFrom(18, 1)))).toEqual({
      ok: true,
      data: { outcome: "under_18" },
    });
    expect(await as(c, () => confirmAdultAction(monthFrom(40)))).toEqual({
      ok: true,
      data: { outcome: "locked" },
    });
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
    expect(Object.keys((await refusal(c.id)) ?? {}).sort()).toEqual(["refusedAt", "userId"]);

    const kid = await customer();
    expect(await as(kid, () => confirmAdultAction(monthFrom(12)))).toEqual({
      ok: true,
      data: { outcome: "under_13" },
    });
    expect(await refusal(kid.id)).toBeDefined();
  });

  it("a future month or one over 120 years ago is a field error and stores nothing", async () => {
    const c = await customer();
    for (const born of [monthFrom(0, 1), monthFrom(121)]) {
      const r = await as(c, () => confirmAdultAction(born));
      expect(r).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", message: AGE_MESSAGES.invalid },
      });
    }
    expect(await refusal(c.id)).toBeUndefined();
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
  });

  it("10 answers an hour per user: the 11th is RATE_LIMITED and isn't checked", async () => {
    const c = await customer();
    for (let i = 0; i < 10; i++) {
      const r = await as(c, () => confirmAdultAction(monthFrom(0, 1)));
      expect(r).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    }
    const r = await as(c, () => confirmAdultAction(monthFrom(30)));
    expect(r).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
  });

  it("limiter Redis down → UNAVAILABLE (fails closed), nothing stored", async () => {
    const c = await customer();
    vi.spyOn(ratelimitRedis(), "eval").mockRejectedValue(new Error("connection refused"));
    const r = await as(c, () => confirmAdultAction(monthFrom(30)));
    expect(r).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(UNAVAILABLE_RETRY_SEC).toBeGreaterThan(0);
    vi.restoreAllMocks();
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
  });

  it("an erased customer is FORBIDDEN and nothing changes", async () => {
    const c = await customer();
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, c.id));
    const r = await as(c, () => confirmAdultAction(monthFrom(30)));
    expect(r).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
  });
});

describe("[P4-03] support reads and clears an under-18 answer (audited, no birth data)", () => {
  it("Owner/Support read it with an admin.read row; clearing writes one audit row with the reason code only", async () => {
    const c = await customer();
    const born = monthFrom(16);
    await as(c, () => confirmAdultAction(born));
    const support = await admin("support");

    const seen = await readAdminAgeCheck(support, c.id);
    expect(seen).toEqual({ adultConfirmedAt: null, refusedAt: expect.any(Date) as unknown });
    const reads = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "admin.read"), eq(auditLogs.entityId, c.id)));
    expect(reads.map((r) => r.meta)).toContainEqual({ reason: "customers.age_check" });

    expect(
      await clearAgeRefusal(support, {
        userId: c.id,
        reason: "entered_wrong_date",
        ip: "203.0.113.9",
      }),
    ).toEqual({ cleared: true });
    expect(await refusal(c.id)).toBeUndefined();
    // Clearing never sets the flag (D5): the customer answers again.
    expect((await profile(c.id))?.isAdultConfirmed).toBe(false);
    const cleared = await db()
      .select({ meta: auditLogs.meta, actor: auditLogs.actorId })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "customer.age_refusal_cleared"), eq(auditLogs.entityId, c.id)),
      );
    expect(cleared).toEqual([{ meta: { reason: "entered_wrong_date" }, actor: support.userId }]);
    expect(JSON.stringify(await auditsOf(c.id))).not.toContain(String(born.year));

    expect(await as(c, () => confirmAdultAction(monthFrom(30)))).toEqual({
      ok: true,
      data: { outcome: "confirmed" },
    });
    expect(await readAdminAgeCheck(await admin("owner"), c.id)).toEqual({
      adultConfirmedAt: expect.any(Date) as unknown,
      refusedAt: null,
    });
  });

  it("nothing to clear → NOT_FOUND, no audit row; Moderator and Finance are FORBIDDEN at the service too", async () => {
    const c = await customer();
    const owner = await admin("owner");
    await expect(
      clearAgeRefusal(owner, { userId: c.id, reason: "other", ip: "203.0.113.9" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: AGE_MESSAGES.noRefusal });
    expect(
      (await auditsOf(c.id)).filter((a) => a.action === "customer.age_refusal_cleared"),
    ).toEqual([]);

    await as(c, () => confirmAdultAction(monthFrom(16)));
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      await expect(
        clearAgeRefusal(scope, { userId: c.id, reason: "other", ip: "203.0.113.9" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(readAdminAgeCheck(scope, c.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await refusal(c.id)).toBeDefined();
  });

  it("the action takes a reason code only: free text is refused by the schema", async () => {
    const c = await customer();
    await as(c, () => confirmAdultAction(monthFrom(16)));
    const support = await admin("support");
    const principal = await loadPrincipal({
      userId: support.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const r = await runAsPrincipal(principal, () =>
      clearAgeRefusalAction({ userId: c.id, reason: "born 2010" as unknown as "other" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await refusal(c.id)).toBeDefined();
    const ok = await runAsPrincipal(principal, () =>
      clearAgeRefusalAction({ userId: c.id, reason: "age_verified" }),
    );
    expect(ok).toEqual({ ok: true, data: { cleared: true } });
    expect(await refusal(c.id)).toBeUndefined();
  });

  it("[P3-02] review help asks before an answer, not while an under-18 one locks, and again after 12 months", async () => {
    await db()
      .insert(featureFlags)
      .values({ key: "ai_review_help", enabled: true, description: "Review help" })
      .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
    const shop = await makeShop({ status: "active" });
    const c = await customer();
    await makeMembership(c.id, shop.id);
    const scope = await requireCustomer(c.principal);
    const shown = () => reviewHelpFor(scope, shop.id);
    expect(await shown()).toBe("ask-age");
    await as(c, () => confirmAdultAction(monthFrom(16)));
    expect(await shown()).toBe("off");
    await db()
      .update(ageRefusals)
      .set({ refusedAt: new Date(Date.now() - 366 * DAY) })
      .where(eq(ageRefusals.userId, c.id));
    expect(await shown()).toBe("ask-age");
  });

  it("an answer older than 12 months no longer locks; the customer may answer again", async () => {
    const c = await customer();
    await as(c, () => confirmAdultAction(monthFrom(16)));
    await db()
      .update(ageRefusals)
      .set({ refusedAt: new Date(Date.now() - 366 * DAY) })
      .where(eq(ageRefusals.userId, c.id));
    expect(await as(c, () => confirmAdultAction(monthFrom(30)))).toEqual({
      ok: true,
      data: { outcome: "confirmed" },
    });
  });
});

describe("[P4-03] the flag set by the confirmation unlocks the existing consumers", () => {
  it("age-restricted offers, review help, 18+ marketing and the leaderboard name", async () => {
    // Review help can only be forced off by env: switch it on in the database (as review-help.test.ts does), and put
    // the row back as it was afterwards (another file in this worker may insert it).
    const [before] = await db()
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, "ai_review_help"));
    onTestFinished(async () => {
      if (before)
        await db().update(featureFlags).set(before).where(eq(featureFlags.key, before.key));
      else await db().delete(featureFlags).where(eq(featureFlags.key, "ai_review_help"));
    });
    await db()
      .insert(featureFlags)
      .values({ key: "ai_review_help", enabled: true })
      .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
    const c = await customer();
    const shop = await makeShop();
    await makeMembership(c.id, shop.id, { marketingOptIn: true });
    const offerId = await makeOffer(shop.id, {
      ageRestricted: true,
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 5 * DAY),
    });
    const scope = await requireCustomer(c.principal);
    const adultMarketing = async () =>
      (
        (await dbAs("system").execute(
          sql`SELECT m.user_id FROM memberships m WHERE m.shop_id = ${shop.id}::uuid
                AND ${memberAcceptsMarketing(true)}`,
        )) as unknown as { user_id: string }[]
      ).map((r) => r.user_id);
    const boardName = async () =>
      (
        (await db().execute(
          sql`SELECT public.game_board_name(c.full_name, c.is_adult_confirmed, 4217::smallint) AS d
                FROM customer_profiles c WHERE c.user_id = ${c.id}::uuid`,
        )) as unknown as { d: string }[]
      )[0]?.d;

    expect(await loadOfferDetail(scope, offerId)).toBeNull();
    expect(await reviewHelpFor(scope, shop.id)).toBe("ask-age");
    expect(await adultMarketing()).toEqual([]);
    const handleName = await boardName();
    expect(handleName).not.toContain("Aisha");

    expect(await as(c, () => confirmAdultAction(monthFrom(25)))).toEqual({
      ok: true,
      data: { outcome: "confirmed" },
    });

    expect((await loadOfferDetail(scope, offerId))?.id).toBe(offerId);
    expect(await reviewHelpFor(scope, shop.id)).toBe("on");
    expect(await adultMarketing()).toEqual([c.id]);
    expect(await boardName()).toBe("Aisha K.");
  });

  it("a blocked account's flag can't be set: the confirmation refuses it", async () => {
    const c = await customer();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, c.id));
    const scope = mintCustomerScope({ userId: c.id });
    const { confirmAdult } = await import("@/server/services/age");
    await expect(confirmAdult(scope, monthFrom(30))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("[P4-04] readOwnAge reads the lock end from SQL, as the definer counts it (FOLLOWUPS P4-03 L3)", () => {
  /** Sets the caller's under-18 answer date by SQL (the definer writes now() only). */
  const refusedAt = (id: string, at: ReturnType<typeof sql>) =>
    db().execute(
      sql`UPDATE public.age_refusals SET refused_at = ${at} WHERE user_id = ${id}::uuid`,
    );

  it("a 29 Feb answer is locked until 28 Feb (interval '12 months'), not 1 Mar (one UTC year)", async () => {
    const c = await customer();
    await as(c, () => confirmAdultAction(monthFrom(16)));
    await refusedAt(c.id, sql`'2028-02-29T10:00:00Z'::timestamptz`);
    const age = await readOwnAge(c.scope);
    expect(age.lockedUntil?.toISOString()).toBe("2029-02-28T10:00:00.000Z");
  });

  it("locked while the definer still refuses, open the moment it would accept again", async () => {
    const c = await customer();
    await as(c, () => confirmAdultAction(monthFrom(16)));
    await refusedAt(c.id, sql`now() - interval '12 months' + interval '1 minute'`);
    expect((await readOwnAge(c.scope)).lockedUntil).toBeInstanceOf(Date);
    expect(await as(c, () => confirmAdultAction(monthFrom(30)))).toEqual({
      ok: true,
      data: { outcome: "locked" },
    });
    await refusedAt(c.id, sql`now() - interval '12 months' - interval '1 minute'`);
    expect((await readOwnAge(c.scope)).lockedUntil).toBeNull();
    expect(await as(c, () => confirmAdultAction(monthFrom(30)))).toEqual({
      ok: true,
      data: { outcome: "confirmed" },
    });
  });
});
