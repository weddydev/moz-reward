import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { REFERRAL_FLAG_RULES } from "@/lib/referrals";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerProfiles,
  fraudFlags,
  memberships,
  outbox,
  referralCodes,
  referrals,
  sessions,
} from "@/server/db/schema";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { flagReferralJob, screenReferralJob } from "@/server/jobs/fraud-referral";
import { transaction, withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { ownReferralCode } from "@/server/repos/referrals";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { joinShop, type JoinInput } from "@/server/services/join";
import { ownInviteCode } from "@/server/services/referrals";
import { runRetention } from "@/server/services/retention-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-11 step A: the friend's attribution at join, the abuse cases (flagged, never refused), the worker's device
 * screen, invite codes, the database walls (0108) and the data-rights hooks. The bonus at approval is step B
 * (`referral-bonus.test.ts`).
 */

type Shop = Awaited<ReturnType<typeof makeShop>>;
const SYSTEM = systemScope("referral tests");
const IP = "203.0.113.71";
const DAY = 86_400_000;
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1";

async function customer() {
  const user = await makeUser();
  return { id: user.id, scope: mintCustomerScope({ userId: user.id }) };
}
type Customer = Awaited<ReturnType<typeof customer>>;

/** A current member of `shop` with their invite code. */
async function referrer(shop: Shop) {
  const c = await customer();
  await makeCustomerProfile(c.id, {});
  const m = await makeMembership(c.id, shop.id);
  const code = await transaction(c.scope, (tx) => ownInviteCode(c.scope, shop.id, tx));
  if (!code) throw new Error("no code");
  return { ...c, membershipId: m.id, code };
}

const join = (c: Customer, shop: Shop, over: Partial<JoinInput> = {}) =>
  transaction(c.scope, (tx) =>
    joinShop(
      c.scope,
      {
        shopCode: shop.shopCode,
        marketingOptIn: false,
        consentVersion: MARKETING_CONSENT_VERSION,
        consentShopName: shop.tradingName ?? shop.name,
        phoneCountries: ["GB"],
        termsVersion: TERMS_OF_USE_VERSION,
        born: null,
        profile: { fullName: "Sam Reed", phone: "+447400123457", birthday: null, over13: true },
        ...over,
      },
      tx,
    ),
  );

const referralOf = async (refereeMembershipId: string) => {
  const [row] = await db()
    .select()
    .from(referrals)
    .where(eq(referrals.refereeMembershipId, refereeMembershipId));
  return row ?? null;
};

const jobsFor = (jobName: "referral-screen" | "referral-flag") =>
  db()
    .select({ payload: outbox.payload, scopeKind: outbox.scopeKind })
    .from(outbox)
    .where(and(eq(outbox.queue, "fraud"), eq(outbox.jobName, jobName)));

/** The flag jobs a join wrote for one membership (the outbox is shared by the file's tests). */
const flagJobsOf = async (membershipId: string) =>
  (await jobsFor("referral-flag")).filter(
    (j) => dataOf(j.payload)["membershipId"] === membershipId,
  );

const flagsOn = (entityId: string) =>
  db().select().from(fraudFlags).where(eq(fraudFlags.entityId, entityId));

/** The envelope's data (sealEnvelope wraps the payload). */
const dataOf = (payload: unknown): Record<string, unknown> =>
  (payload as { data: Record<string, unknown> }).data;

async function addSession(userId: string, ip = IP, userAgent = UA): Promise<void> {
  await db()
    .insert(sessions)
    .values({
      userId,
      token: `t_${newId()}`,
      ipAddress: ip,
      userAgent,
      expiresAt: new Date(Date.now() + DAY),
    });
}

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

describe("[P3-11] invite codes", () => {
  it("one random 10-character code per membership, never the member ID; the same code on every call", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    expect(r.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{10}$/);
    const [profile] = await db()
      .select({ memberId: customerProfiles.memberId })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, r.id));
    expect(r.code).not.toContain(profile?.memberId ?? "-");
    const again = await transaction(r.scope, (tx) => ownInviteCode(r.scope, shop.id, tx));
    expect(again).toBe(r.code);
    // Two first calls at once: one row, both see the same code.
    const other = await customer();
    await makeMembership(other.id, shop.id);
    const [a, b] = await Promise.all([
      transaction(other.scope, (tx) => ownInviteCode(other.scope, shop.id, tx)),
      transaction(other.scope, (tx) => ownInviteCode(other.scope, shop.id, tx)).catch(() =>
        transaction(other.scope, (tx) => ownInviteCode(other.scope, shop.id, tx)),
      ),
    ]);
    expect(a).toBe(b);
    const rows = await db().select().from(referralCodes).where(eq(referralCodes.shopId, shop.id));
    expect(rows).toHaveLength(2);
  });

  it("a code collision tries a new code; no code for a non-member or a member who left", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const c = await customer();
    await makeMembership(c.id, shop.id);
    const codes = [r.code, "ABCDEFGH23"];
    const code = await transaction(c.scope, (tx) =>
      ownReferralCode(c.scope, shop.id, tx, () => codes.shift() ?? "ZZZZZZZZZZ"),
    );
    expect(code).toBe("ABCDEFGH23");

    const stranger = await customer();
    expect(
      await transaction(stranger.scope, (tx) => ownInviteCode(stranger.scope, shop.id, tx)),
    ).toBeNull();
    const gone = await customer();
    await makeMembership(gone.id, shop.id, { leftAt: new Date() });
    expect(
      await transaction(gone.scope, (tx) => ownInviteCode(gone.scope, shop.id, tx)),
    ).toBeNull();
  });

  it("RLS: another customer can't read a code or insert one for someone else's membership; codes never change", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const other = await customer();
    const seen = await withScope(other.scope, (q) => q.select().from(referralCodes));
    expect(seen).toEqual([]);
    expect(
      await pgCode(() =>
        withScope(other.scope, (q) =>
          q
            .insert(referralCodes)
            .values({ shopId: shop.id, membershipId: r.membershipId, code: "QQQQQQQQQQ" }),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        db()
          .update(referralCodes)
          .set({ code: "QQQQQQQQQQ" })
          .where(eq(referralCodes.membershipId, r.membershipId)),
      ),
    ).toBeDefined();
    // The team doesn't read members' codes either.
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect(await withScope(owner, (q) => q.select().from(referralCodes))).toEqual([]);
  });
});

describe("[P3-11] attribution at join", () => {
  it("a first join with a member's code is attributed (pending) and asks the worker to screen it; the result is the same as without a code", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const friend = await customer();
    const result = await join(friend, shop, { referralCode: r.code.toLowerCase() });
    expect(result).toMatchObject({ shopId: shop.id, firstJoin: true });
    const row = await referralOf(result.membershipId);
    expect(row).toMatchObject({
      shopId: shop.id,
      referrerMembershipId: r.membershipId,
      status: "pending",
      screenedAt: null,
    });
    const screens = (await jobsFor("referral-screen")).filter(
      (j) => dataOf(j.payload)["referralId"] === row?.id,
    );
    expect(screens).toEqual([expect.objectContaining({ scopeKind: "customer" })]);
    expect(await flagJobsOf(result.membershipId)).toEqual([]);
  });

  it("unknown, malformed, another shop's and the member's own code: the join goes on, no referral, one flag each", async () => {
    const shop = await makeShop();
    const otherShop = await makeShop();
    const elsewhere = await referrer(otherShop);
    const cases: { code: string; rule: string }[] = [
      { code: "ZZZZZZZZZZ", rule: REFERRAL_FLAG_RULES.unknown },
      { code: "<script>alert(1)</script>", rule: REFERRAL_FLAG_RULES.unknown },
      { code: elsewhere.code, rule: REFERRAL_FLAG_RULES.other_shop },
    ];
    for (const { code, rule } of cases) {
      const friend = await customer();
      const result = await join(friend, shop, { referralCode: code });
      expect(result.firstJoin).toBe(true);
      expect(await referralOf(result.membershipId)).toBeNull();
      const flags = (await jobsFor("referral-flag")).filter(
        (j) => dataOf(j.payload)["membershipId"] === result.membershipId,
      );
      expect(flags.map((j) => dataOf(j.payload))).toEqual([
        { entity: "membership", membershipId: result.membershipId, rule },
      ]);
      const out = await flagReferralJob(
        { entity: "membership", membershipId: result.membershipId, rule: rule as never },
        friend.scope,
      );
      expect(out).toEqual({ flagged: true, rule });
      const stored = await flagsOn(result.membershipId);
      expect(stored).toEqual([
        expect.objectContaining({ rule, entity: "membership", status: "open" }),
      ]);
      // Ids only: never the code that was typed.
      expect(JSON.stringify(stored[0]?.details)).not.toContain(code);
      // A retry adds nothing.
      await flagReferralJob(
        { entity: "membership", membershipId: result.membershipId, rule: rule as never },
        friend.scope,
      );
      expect(await flagsOn(result.membershipId)).toHaveLength(1);
    }

    // Own code: a member of shop A joins shop B with their shop-A code.
    const result = await join(elsewhere, shop, { referralCode: elsewhere.code });
    expect(await referralOf(result.membershipId)).toBeNull();
    const own = (await jobsFor("referral-flag")).filter(
      (j) => dataOf(j.payload)["membershipId"] === result.membershipId,
    );
    expect(own.map((j) => dataOf(j.payload)["rule"])).toEqual([REFERRAL_FLAG_RULES.self]);
  });

  it("(C-72) a rejoin is never attributed, with or without a code, and raises no flag", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const friend = await customer();
    await makeCustomerProfile(friend.id, {});
    const m = await makeMembership(friend.id, shop.id, { leftAt: new Date(Date.now() - DAY) });
    const result = await join(friend, shop, { referralCode: r.code });
    expect(result).toMatchObject({ membershipId: m.id, firstJoin: true });
    expect(await referralOf(m.id)).toBeNull();
    expect(await flagJobsOf(m.id)).toEqual([]);
    // Re-scanning while a member: nothing either.
    await join(friend, shop, { referralCode: r.code });
    expect(await referralOf(m.id)).toBeNull();
  });

  it("a referrer who has left: no attribution, no flag", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, r.membershipId));
    const friend = await customer();
    const result = await join(friend, shop, { referralCode: r.code });
    expect(await referralOf(result.membershipId)).toBeNull();
    expect(await flagJobsOf(result.membershipId)).toEqual([]);
  });

  it("referral_attribute: only the caller's own current membership, created in this transaction; customers only", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const friend = await customer();
    const old = await makeMembership(friend.id, shop.id);
    const call = (scope: Parameters<typeof withScope>[0], membershipId: string) =>
      withScope(scope, (q) =>
        q.execute<{ outcome: string }>(
          sql`SELECT public.referral_attribute(${newId()}::uuid, ${r.code}, ${membershipId}::uuid) AS outcome`,
        ),
      );
    // An older membership: not new (the database decides, whatever the caller passes).
    expect([...(await call(friend.scope, old.id))][0]?.outcome).toBe("not_new");
    // Someone else's membership.
    const other = await customer();
    expect(await pgCode(() => call(other.scope, old.id))).toBe("42501");
    // A team scope.
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect(await pgCode(() => call(owner, old.id))).toBe("42501");
    // Nobody inserts a referral directly.
    expect(
      await pgCode(() =>
        withScope(friend.scope, (q) =>
          q.insert(referrals).values({
            shopId: shop.id,
            referrerMembershipId: r.membershipId,
            refereeMembershipId: old.id,
          }),
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P3-11] the device screen", () => {
  async function attributed() {
    const shop = await makeShop();
    const r = await referrer(shop);
    const friend = await customer();
    const result = await join(friend, shop, { referralCode: r.code });
    const row = await referralOf(result.membershipId);
    if (!row) throw new Error("not attributed");
    return { shop, r, friend, referralId: row.id, membershipId: result.membershipId };
  }

  it("different devices → eligible; a retry changes nothing", async () => {
    const { friend, referralId, r, membershipId } = await attributed();
    await addSession(r.id, "198.51.100.1");
    await addSession(friend.id, "198.51.100.2");
    expect(await screenReferralJob({ referralId }, friend.scope)).toEqual({
      referralId,
      verdict: "eligible",
    });
    expect(await referralOf(membershipId)).toMatchObject({
      status: "eligible",
      rejectReason: null,
    });
    expect((await referralOf(membershipId))?.screenedAt).toBeInstanceOf(Date);
    expect(await screenReferralJob({ referralId }, friend.scope)).toEqual({
      referralId,
      verdict: "already-screened",
    });
    expect(await flagsOn(referralId)).toEqual([]);
  });

  it("the same device (IP + user agent in 30 days) → rejected, one flag and one audit row", async () => {
    const { friend, referralId, r, membershipId, shop } = await attributed();
    await addSession(r.id);
    await addSession(friend.id);
    expect(await screenReferralJob({ referralId }, friend.scope)).toEqual({
      referralId,
      verdict: "rejected",
    });
    expect(await referralOf(membershipId)).toMatchObject({
      status: "rejected",
      rejectReason: "same_device",
    });
    const flags = await flagsOn(referralId);
    expect(flags).toEqual([
      expect.objectContaining({ rule: REFERRAL_FLAG_RULES.sameDevice, entity: "referral" }),
    ]);
    expect(flags[0]?.details).toMatchObject({ shopId: shop.id, signal: "ip+ua", matches: 1 });
    const audits = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "fraud_flag.raise_referral"), eq(auditLogs.entityId, referralId)),
      );
    expect(audits).toEqual([{ meta: { rule: REFERRAL_FLAG_RULES.sameDevice, shopId: shop.id } }]);
    await screenReferralJob({ referralId }, friend.scope);
    expect(await flagsOn(referralId)).toHaveLength(1);
  });

  it("runs only under the friend's own scope (another customer or a team scope: skipped, nothing changes)", async () => {
    const { shop, referralId, membershipId } = await attributed();
    const other = await customer();
    expect(await screenReferralJob({ referralId }, other.scope)).toEqual({
      skipped: "not-visible",
    });
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect(await screenReferralJob({ referralId }, owner)).toEqual({ skipped: "not-visible" });
    expect((await referralOf(membershipId))?.status).toBe("pending");
  });

  it("the guard: the web role can't screen; the worker can't close; a closed referral never changes", async () => {
    const { friend, referralId, shop } = await attributed();
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    // moz_app: pending → eligible refused (no column grant for screened_at; the guard too).
    expect(
      await pgCode(() =>
        withScope(owner, (q) =>
          q.update(referrals).set({ status: "eligible" }).where(eq(referrals.id, referralId)),
        ),
      ),
    ).toBeDefined();
    await screenReferralJob({ referralId }, friend.scope);
    // moz_worker: eligible → rewarded refused.
    expect(
      await pgCode(() =>
        dbAs("system").execute(
          sql`UPDATE referrals SET status = 'lapsed', decided_at = now(), decided_by = ${ownerUser.id}::uuid,
                request_id = ${newId()}::uuid WHERE id = ${referralId}::uuid`,
        ),
      ),
    ).toBe("42501");
    // A rejected referral is final for everyone (the migration owner included).
    const rejected = await attributed();
    await addSession(rejected.r.id);
    await addSession(rejected.friend.id);
    await screenReferralJob({ referralId: rejected.referralId }, rejected.friend.scope);
    expect(
      await pgCode(() =>
        db()
          .update(referrals)
          .set({ status: "eligible", rejectReason: null })
          .where(eq(referrals.id, rejected.referralId)),
      ),
    ).toBe("42501");
  });
});

describe("[P3-11] the customer's data rights", () => {
  it("the DSAR export lists both sides' referrals (no other member named) and the invite codes", async () => {
    const shop = await makeShop({ name: "Corner Deli" });
    const r = await referrer(shop);
    const friend = await customer();
    const result = await join(friend, shop, { referralCode: r.code });
    expect(await referralOf(result.membershipId)).not.toBeNull();
    const mine = await readDsarData(SYSTEM, r.id, () => "");
    const [mineRow] = mine["referrals"] ?? [];
    expect(typeof mineRow?.["started_at"]).toBe("string");
    expect({ ...mineRow, started_at: null }).toEqual({
      shop: "Corner Deli",
      role: "you referred a friend",
      status: "pending",
      your_bonus_gold: null,
      started_at: null,
      decided_at: null,
    });
    expect(mine["invite_codes"]).toEqual([
      expect.objectContaining({ shop: "Corner Deli", invite_code: r.code }),
    ]);
    const theirs = await readDsarData(SYSTEM, friend.id, () => "");
    expect(theirs["referrals"]).toEqual([
      expect.objectContaining({ role: "a friend referred you", status: "pending" }),
    ]);
    expect(JSON.stringify(theirs)).not.toContain(r.code);
    expect(JSON.stringify(mine)).not.toContain(friend.id);
  });

  it("erasure deletes the customer's invite codes; their referrals stay (membership ids only)", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const friend = await customer();
    const result = await join(friend, shop, { referralCode: r.code });
    const u = await makeUser();
    await makeAdmin(u.id, "owner");
    const admin = mintAdminScope({ userId: u.id, role: "owner" });
    const opened = await openCustomerDataRequest(admin, { userId: r.id, kind: "deletion", ip: IP });
    await runCustomerEraseJob({ requestId: opened.request.id }, admin);
    expect(
      await db().select().from(referralCodes).where(eq(referralCodes.membershipId, r.membershipId)),
    ).toEqual([]);
    expect(await referralOf(result.membershipId)).not.toBeNull();
  });

  it("retention deletes a referral 24 months after it closed (or the friend joined); the worker can't sooner", async () => {
    const shop = await makeShop();
    const r = await referrer(shop);
    const make = async (createdAt: Date): Promise<string> => {
      const u = await makeUser();
      const m = await makeMembership(u.id, shop.id);
      const id = newId();
      await db().insert(referrals).values({
        id,
        shopId: shop.id,
        referrerMembershipId: r.membershipId,
        refereeMembershipId: m.id,
        createdAt,
      });
      return id;
    };
    const gone = await make(new Date(Date.now() - 732 * DAY));
    const stays = await make(new Date(Date.now() - 700 * DAY));
    await expect(
      dbAs("system").execute(sql`DELETE FROM referrals WHERE id = ${stays}::uuid`),
    ).rejects.toThrow();
    const result = await runRetention(SYSTEM);
    expect(result.referrals).toBeGreaterThanOrEqual(1);
    const left = (
      await db()
        .select({ id: referrals.id })
        .from(referrals)
        .where(eq(referrals.referrerMembershipId, r.membershipId))
    ).map((x) => x.id);
    expect(left).toEqual([stays]);
    expect(left).not.toContain(gone);
  });
});
