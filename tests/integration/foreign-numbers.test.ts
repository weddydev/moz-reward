import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { joinShopAction } from "@/features/join/actions";
import { updateMyProfileAction } from "@/features/me/actions";
import { AGE_MESSAGES } from "@/lib/age";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { ADMIN_CODE_HINT, DEMO_MOBILE_ONLY, UK_MOBILE_ONLY } from "@/lib/mobile-copy";
import { getAuth } from "@/server/auth/auth";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, customerProfiles, memberships, outbox, sessions } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { readOwnProfile } from "@/server/repos/profiles";
import { phoneBlindIndex } from "@/server/security/field-keys";
import {
  openAccountRecovery,
  type OpenRecoveryInput,
  RECOVERY_MESSAGES,
} from "@/server/services/account-recovery";
import { readAdminCustomerDetail, searchCustomers } from "@/server/services/admin-customers";
import { listCustomers, PHONE_SEARCH_LIMIT, revealMemberPhone } from "@/server/services/customers";
import { phoneForEdit } from "@/server/services/phone";
import {
  fakeEmail,
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";
import { approvedVisit, currentMembership } from "@/server/testing/visits";

/**
 * [DI-02] Everything that reads or changes a stored number from Saudi Arabia, India or Pakistan (security design check
 * items 1, 5, 6, 7, 8): Edit profile, the shop's member search and reveal, the admin lookup, account recovery, and what
 * is left when their countries are switched off (IC-1) with such accounts present.
 */
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));
const countries = (on: boolean) => vi.stubEnv("SHOP_COUNTRIES", on ? "SA,IN,PK" : "");
afterEach(() => {
  vi.unstubAllEnvs();
});

const IP = "203.0.113.62";
const HOUR = 3_600_000;
/** Random subscriber digits, so searches never meet another test's member. */
const digits = (n: number): string =>
  Array.from({ length: n }, () => String(Math.floor(Math.random() * 10))).join("");

async function errorOf(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

const confirmedAdult = (userId: string) =>
  db()
    .update(customerProfiles)
    .set({ isAdultConfirmed: true, adultConfirmedAt: new Date() })
    .where(eq(customerProfiles.userId, userId));

async function memberWith(phone: string, shopId?: string) {
  const user = await makeUser({ password: null });
  const profile = await makeCustomerProfile(user.id, { fullName: "Aisha Khan" });
  await setCustomerPhone(user.id, phone);
  const membership = shopId ? await makeMembership(user.id, shopId) : null;
  return {
    userId: user.id,
    email: user.email,
    memberId: profile.memberId,
    membershipId: membership?.id ?? "",
  };
}

const stored = async (userId: string) =>
  (
    await db()
      .select({
        hash: customerProfiles.phoneHash,
        enc: customerProfiles.phoneEnc,
        name: customerProfiles.fullName,
      })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, userId))
  )[0];

const notices = (userId: string) =>
  db()
    .select({ id: outbox.id })
    .from(outbox)
    .where(and(eq(outbox.jobName, "account-phone-changed"), eq(outbox.scopeUserId, userId)));

/** Me → Save changes, as the form sends it (the phone as typed). */
async function save(
  userId: string,
  phone: string,
  { fullName = "Aisha Khan", signedInAgoMs = 0 } = {},
) {
  const principal = await loadPrincipal({
    userId,
    mfaVerified: false,
    sessionCreatedAt: new Date(Date.now() - signedInAgoMs),
  });
  return runAsPrincipal(principal, () =>
    updateMyProfileAction({ fullName, phone, birthdayDay: null, birthdayMonth: null }),
  );
}

const NUMBERS = [
  ["GB", "+447400123456"],
  ["SA", "+966501234567"],
  ["IN", "+917400123456"], // read as a UK number it would be +447400123456
  ["PK", "+923012345678"],
] as const;

describe("[DI-02] Edit profile keeps a number that wasn't touched (item 1)", () => {
  it.each(NUMBERS.flatMap(([c, n]) => [[c, n, true] as const, [c, n, false] as const]))(
    "%s %s: a name-only save, the countries on %s, leaves the stored number alone and sends no notice",
    async (_country, e164, on) => {
      countries(on);
      const m = await memberWith(e164);
      const before = await stored(m.userId);
      // Hours after signing in: only a changed number asks for a fresh sign-in.
      expect(
        await save(m.userId, phoneForEdit(e164), { fullName: "Aisha New", signedInAgoMs: HOUR }),
      ).toEqual({ ok: true, data: { status: "saved", fields: ["name"] } });
      expect(await stored(m.userId)).toEqual({ ...before, name: "Aisha New" });
      expect(before?.hash).toBe(phoneBlindIndex(e164));
      expect(await notices(m.userId)).toEqual([]);
    },
  );

  it("a changed number is read as the UK's unless it has a code, and still wants a fresh sign-in and sends the notice", async () => {
    countries(true);
    const m = await memberWith("+917400123456");
    expect(await save(m.userId, "07400 123456", { signedInAgoMs: HOUR })).toMatchObject({
      ok: false,
      error: { code: "REAUTH_REQUIRED" },
    });
    expect((await stored(m.userId))?.hash).toBe(phoneBlindIndex("+917400123456"));
    // [IC-4] A new number from outside the UK is for people who confirmed they are 18 or over.
    expect(await save(m.userId, "+966 50 123 4567")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { phone: [AGE_MESSAGES.numberNeedsAdult] } },
    });
    expect((await stored(m.userId))?.hash).toBe(phoneBlindIndex("+917400123456"));
    await confirmedAdult(m.userId);
    expect(await save(m.userId, "+966 50 123 4567")).toMatchObject({
      ok: true,
      data: { fields: ["phone"] },
    });
    expect((await stored(m.userId))?.hash).toBe(phoneBlindIndex("+966501234567"));
    expect(await notices(m.userId)).toHaveLength(1);
  });

  it("another country's number or a landline is refused on the phone field, never echoed", async () => {
    countries(true);
    const m = await memberWith("+966501234567");
    for (const typed of ["+1 415 555 2671", "020 7946 0018"]) {
      const res = await save(m.userId, typed);
      expect(res).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", fieldErrors: { phone: [DEMO_MOBILE_ONLY] } },
      });
      expect(JSON.stringify(res)).not.toContain(typed);
    }
    expect((await stored(m.userId))?.hash).toBe(phoneBlindIndex("+966501234567"));
  });
});

const team = async (shopId: string, role: "owner" | "staff" = "staff"): Promise<ShopScope> => {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
};
const find = async (scope: ShopScope, q: string): Promise<string[]> =>
  (
    await listCustomers(scope, {
      now: new Date(),
      segment: "all",
      sort: "recent",
      q,
      after: null,
      limit: 25,
      ip: IP,
    })
  ).rows.map((r) => r.membershipId);

describe("[DI-02] the shop team's member search (item 8)", () => {
  it("a Saudi shop finds its member by the local number; another Saudi shop finds nobody; the audit has no number", async () => {
    const shop = await makeShop({ country: "SA" });
    const m = await memberWith("+966501234567", shop.id);
    const staff = await team(shop.id);
    expect(await find(staff, "0501234567")).toEqual([m.membershipId]);
    expect(await find(staff, "+966 50 123 4567")).toEqual([m.membershipId]);
    expect(await find(await team((await makeShop({ country: "SA" })).id), "0501234567")).toEqual(
      [],
    );
    const rows = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.actorId, staff.userId), eq(auditLogs.action, "customer.phone_search")),
      );
    expect(rows.map((r) => r.meta)).toEqual([{ found: 1 }, { found: 1 }]);
    expect(JSON.stringify(rows)).not.toMatch(/501234567|50 123 4567/);
    expect(JSON.stringify(rows)).not.toContain(phoneBlindIndex("+966501234567"));
  });

  it("the shop's row decides the country: an Indian shop reads a bare number as Indian", async () => {
    const shop = await makeShop({ country: "IN" });
    const indian = await memberWith("+917400123456", shop.id);
    const british = await memberWith("+447400123456", shop.id);
    const staff = await team(shop.id);
    expect(await find(staff, "7400123456")).toEqual([indian.membershipId]);
    expect(await find(staff, "+44 7400 123456")).toEqual([british.membershipId]);
  });

  it("the hourly phone-search limit counts foreign numbers too: the 31st is refused", async () => {
    const staff = await team((await makeShop({ country: "PK" })).id);
    expect(PHONE_SEARCH_LIMIT.max).toBe(30);
    for (let i = 0; i < PHONE_SEARCH_LIMIT.max; i++) await find(staff, "0301 2345678");
    expect((await errorOf(() => find(staff, "0301 2345678"))).code).toBe("RATE_LIMITED");
  });
});

async function admin(): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, "support", { createdAt: new Date(Date.now() - 30 * 24 * HOUR) });
  return mintAdminScope({ userId: u.id, role: "support" });
}
const lookup = async (scope: AdminScope, q: string) => {
  const r = await searchCustomers(scope, { q, filters: {}, after: null, ip: IP });
  return { kind: r.kind, users: r.items.map((i) => i.userId) };
};
const recovery = (m: { memberId: string }, shopId: string, phone: string): OpenRecoveryInput => ({
  memberId: m.memberId,
  phone,
  shopId,
  newEmail: fakeEmail("moved"),
  ip: IP,
});

describe("[DI-02] admin lookup and account recovery (item 7)", () => {
  it("the lookup finds +91 and +966 numbers; without the code nothing is searched", async () => {
    const support = await admin();
    const sa = digits(7);
    const inn = digits(8);
    const saudi = await memberWith(`+96650${sa}`);
    const indian = await memberWith(`+9198${inn}`);
    expect(await lookup(support, `+966 50 ${sa}`)).toEqual({
      kind: "phone",
      users: [saudi.userId],
    });
    expect(await lookup(support, `0091 98${inn}`)).toEqual({
      kind: "phone",
      users: [indian.userId],
    });
    expect(await lookup(support, `050${sa}`)).toEqual({ kind: "invalid", users: [] });
  });

  it("recovery takes a +91 number as the proof; a wrong one gets the same single answer; no code asks for it", async () => {
    const support = await admin();
    const shop = await makeShop({ country: "IN" });
    await makeProgramme(shop.id);
    const m = await memberWith("+919876543210", shop.id);
    // The third proof: the shop they visited last.
    const membership = await currentMembership(shop.id, m.userId);
    if (!membership) throw new Error("no membership");
    await approvedVisit(membership, { amountPence: 1_000 });
    const wrong = await errorOf(() =>
      openAccountRecovery(support, recovery(m, shop.id, "+91 98765 43211")),
    );
    expect(wrong).toMatchObject({ code: "VALIDATION", message: RECOVERY_MESSAGES.mismatch });
    expect(wrong.fieldErrors ?? {}).toEqual({});
    const bare = await errorOf(() =>
      openAccountRecovery(support, recovery(m, shop.id, "98765 43210")),
    );
    expect(bare.fieldErrors).toEqual({ phone: [ADMIN_CODE_HINT] });
    const us = await errorOf(() =>
      openAccountRecovery(support, recovery(m, shop.id, "+1 415 555 2671")),
    );
    expect(us.fieldErrors).toEqual({ phone: [DEMO_MOBILE_ONLY] });
    const opened = await openAccountRecovery(support, recovery(m, shop.id, "+91 98765 43210"));
    expect(opened.userId).toBe(m.userId);
  });
});

type TestHelpers = { login(o: { userId: string }): Promise<{ token: string }> };

describe("[DI-02] every country switched off with a Saudi member present (item 5)", () => {
  it("sign-in, membership, earning, display, masking and reveal go on; the number still finds and proves, but none can be set anew (IC-1, M2)", async () => {
    countries(true);
    const shop = await makeShop({ country: "SA", name: "Riyadh Roasters" });
    await makeProgramme(shop.id);
    const user = await makeUser({ password: null });
    const principal = await loadPrincipal({
      userId: user.id,
      mfaVerified: false,
      sessionCreatedAt: new Date(),
    });
    const joined = await runAsPrincipal(principal, () =>
      joinShopAction({
        shopCode: shop.shopCode,
        marketingOptIn: false,
        consentVersion: MARKETING_CONSENT_VERSION,
        termsVersion: TERMS_OF_USE_VERSION,
        born: { year: 1990, month: 1 },
        consentShopName: shop.name,
        profile: {
          fullName: "Aisha Khan",
          phone: "0501234567",
          birthdayDay: null,
          birthdayMonth: null,
          over13: true,
        },
      }),
    );
    expect(joined).toMatchObject({ ok: true });

    countries(false);
    // Signing in: a new session for the account, which resolves to the same customer.
    const helpers = ((await getAuth().$context) as unknown as { test: TestHelpers }).test;
    await helpers.login({ userId: user.id });
    expect(await db().select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(1);

    // Earning: a real request approved by the owner.
    const membership = await currentMembership(shop.id, user.id);
    if (!membership) throw new Error("no membership");
    await approvedVisit(membership, { amountPence: 1_000 });
    const [after] = await db().select().from(memberships).where(eq(memberships.id, membership.id));
    expect(after?.purchaseCount).toBe(1);
    expect(after?.progressGold).toBeGreaterThan(0);

    // Display, masking, reveal.
    const own = await readOwnProfile(mintCustomerScope({ userId: user.id }));
    expect(phoneForEdit(own?.phoneE164 ?? "")).toBe("+966 50 123 4567");
    const support = await admin();
    expect((await readAdminCustomerDetail(support, user.id))?.maskedPhone).toBe(
      "+966 05••• •••567",
    );
    const owner = await team(shop.id, "owner");
    expect(await revealMemberPhone(owner, membership.id)).toEqual({
      phoneE164: "+966501234567",
      display: "+966 50 123 4567",
    });

    // Look-ups take a stored number whatever is switched on: the shop's search, the admin's and a recovery's proof.
    for (const q of ["0501234567", "+966 50 123 4567"])
      expect(await find(owner, q), q).toEqual([membership.id]);
    const memberId = own?.memberId ?? "";
    expect((await lookup(support, "+966501234567")).users).toContain(user.id);
    const opened = await openAccountRecovery(
      support,
      recovery({ memberId }, shop.id, "+966501234567"),
    );
    expect(opened.userId).toBe(user.id);

    // A new or changed foreign number is refused with today's words; the name alone still saves.
    expect(await save(user.id, "+966 55 123 4567")).toMatchObject({
      ok: false,
      error: { fieldErrors: { phone: [UK_MOBILE_ONLY] } },
    });
    expect(await save(user.id, "+966 50 123 4567", { fullName: "Aisha New" })).toMatchObject({
      ok: true,
      data: { fields: ["name"] },
    });
    expect((await stored(user.id))?.hash).toBe(phoneBlindIndex("+966501234567"));
  });
});
