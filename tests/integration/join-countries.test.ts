import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmAdultAction } from "@/features/age/actions";
import { joinShopAction } from "@/features/join/actions";
import { OVER_13_REQUIRED } from "@/features/join/profile-input";
import { AGE_MESSAGES, londonYearMonth } from "@/lib/age";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import type { CountryCode } from "@/lib/countries";
import { RELOAD_TO_JOIN } from "@/lib/join-asks";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { COUNTRY_CODE_NEEDED, DEMO_MOBILE_ONLY, UK_MOBILE_ONLY } from "@/lib/mobile-copy";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  ageRefusals,
  auditLogs,
  customerProfiles,
  marketingConsents,
  memberships,
} from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { readOwnProfile } from "@/server/repos/profiles";
import { phoneBlindIndex } from "@/server/security/field-keys";
import { CONSENT_OUTDATED, joinAsks, joinShop } from "@/server/services/join";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";

/**
 * [DI-02] Joining a shop with a mobile from the four demo countries (security design check items 2, 3, 4): the number is
 * read as the shop row's country, only while that country is on (IC-1), and nothing the caller sends can change either.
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

async function customer() {
  const user = await makeUser();
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: false,
    sessionCreatedAt: new Date(),
  });
  return { id: user.id, principal };
}
type Customer = Awaited<ReturnType<typeof customer>>;
type Shop = Awaited<ReturnType<typeof makeShop>>;

const shopIn = (country: CountryCode) => makeShop({ country, name: `Demo ${country}` });

const today = londonYearMonth(new Date());
/** Born this month `years` years ago. */
const aged = (years: number) => ({ year: today.year - years, month: today.month });

/** The sheet's call with everything agreed and an adult's answer (ignored where 18+ isn't needed). */
const call = (
  c: Customer,
  shop: Shop,
  phone: string,
  extra: { top?: Record<string, unknown>; profile?: Record<string, unknown> } = {},
) =>
  runAsPrincipal(c.principal, () =>
    joinShopAction({
      shopCode: shop.shopCode,
      marketingOptIn: false,
      consentVersion: MARKETING_CONSENT_VERSION,
      consentShopName: shop.name,
      profile: {
        fullName: "Aisha Khan",
        phone,
        birthdayDay: null,
        birthdayMonth: null,
        over13: true,
        ...extra.profile,
      },
      termsVersion: TERMS_OF_USE_VERSION,
      born: aged(30),
      ...extra.top,
    }),
  );

const storedPhone = async (c: Customer) =>
  (await readOwnProfile(mintCustomerScope({ userId: c.id })))?.phoneE164 ?? null;

async function expectRefused(c: Customer, res: unknown, message: string, typed: string) {
  expect(res).toMatchObject({
    ok: false,
    error: { code: "VALIDATION", fieldErrors: { "profile.phone": [message] } },
  });
  // The number is personal data: never echoed.
  expect(JSON.stringify(res)).not.toContain(typed);
  expect(await storedPhone(c)).toBeNull();
  expect(await db().select().from(memberships).where(eq(memberships.userId, c.id))).toEqual([]);
}

describe("[DI-02] join with every country on", () => {
  it.each([
    ["SA", "050 123 4567", "+966501234567"],
    ["IN", "98765 43210", "+919876543210"],
    ["PK", "0301 2345678", "+923012345678"],
    ["IN", "7400 123456", "+917400123456"],
    ["IN", "+44 7400 123456", "+447400123456"],
    ["SA", "+44 7400 123456", "+447400123456"],
    ["GB", "07400 123456", "+447400123456"],
    ["GB", "+966 50 123 4567", "+966501234567"],
  ] as const)("at a %s shop %s is stored as %s", async (country, typed, e164) => {
    countries(true);
    const c = await customer();
    expect(await call(c, await shopIn(country), typed)).toMatchObject({
      ok: true,
      data: { firstJoin: true },
    });
    expect(await storedPhone(c)).toBe(e164);
    const [row] = await db()
      .select({ hash: customerProfiles.phoneHash })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, c.id));
    expect(row?.hash).toBe(phoneBlindIndex(e164));
  });

  it.each([
    ["IN", "07400 123456", COUNTRY_CODE_NEEDED],
    ["SA", "07400 123456", COUNTRY_CODE_NEEDED],
    ["SA", "011 234 5678", DEMO_MOBILE_ONLY],
    ["GB", "+1 415 555 2671", DEMO_MOBILE_ONLY],
  ] as const)("at a %s shop %s is refused and nothing is written", async (country, typed, msg) => {
    countries(true);
    const c = await customer();
    await expectRefused(c, await call(c, await shopIn(country), typed), msg, typed);
  });

  it("a country or dialling code sent by the caller is refused, at the top level and in the profile", async () => {
    countries(true);
    const c = await customer();
    const shop = await shopIn("GB");
    for (const extra of [
      { top: { country: "SA" } },
      { top: { phoneCountries: ["GB", "SA"] } },
      { profile: { country: "SA" } },
      { profile: { dialCode: "+966" } },
    ])
      expect(await call(c, shop, "0501234567", extra)).toMatchObject({
        ok: false,
        error: { code: "VALIDATION" },
      });
    expect(await storedPhone(c)).toBeNull();
  });

  it("a second shop, in another country, never overwrites the number", async () => {
    countries(true);
    const c = await customer();
    await call(c, await shopIn("SA"), "0501234567");
    expect(await call(c, await shopIn("IN"), "98765 43210")).toMatchObject({
      ok: true,
      data: { firstJoin: true },
    });
    expect(await storedPhone(c)).toBe("+966501234567");
  });
});

describe("[DI-02] join with every country off", () => {
  it.each(["+966 50 123 4567", "+91 98765 43210", "+92 301 2345678", "050 123 4567"])(
    "%s is refused with the UK-only message, even at a shop outside the UK",
    async (typed) => {
      countries(false);
      for (const country of ["GB", "SA"] as const) {
        const c = await customer();
        await expectRefused(c, await call(c, await shopIn(country), typed), UK_MOBILE_ONLY, typed);
      }
    },
  );

  it("[IC-1] India off, Saudi Arabia on: an Indian number is refused, at an Indian shop too; a Saudi one joins", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA");
    for (const [country, typed] of [
      ["IN", "98765 43210"],
      ["GB", "+91 98765 43210"],
    ] as const) {
      const c = await customer();
      const words = "Enter a mobile number from the UK or Saudi Arabia.";
      await expectRefused(c, await call(c, await shopIn(country), typed), words, typed);
    }
    const c = await customer();
    expect(await call(c, await shopIn("SA"), "0501234567")).toMatchObject({ ok: true });
  });

  it("a UK mobile still joins, and an existing foreign member joins another shop", async () => {
    countries(true);
    const c = await customer();
    await call(c, await shopIn("SA"), "0501234567");
    countries(false);
    expect(await call(c, await shopIn("GB"), "ignored")).toMatchObject({ ok: true });
    expect(await storedPhone(c)).toBe("+966501234567");
    const uk = await customer();
    expect(await call(uk, await shopIn("GB"), "07400 123456")).toMatchObject({ ok: true });
    expect(await storedPhone(uk)).toBe("+447400123456");
  });
});

/** Every row a refused join could have left behind for the account. */
const traces = async (c: Customer) => ({
  profiles: (await profileOf(c)) ? 1 : 0,
  memberships: (await shopsOf(c)).length,
  refusals: (await refusalOf(c)) ? 1 : 0,
  consents: (await db().select().from(marketingConsents).where(eq(marketingConsents.userId, c.id)))
    .length,
  audits: (await db().select().from(auditLogs).where(eq(auditLogs.actorId, c.id))).length,
});
const NO_TRACE = { profiles: 0, memberships: 0, refusals: 0, consents: 0, audits: 0 };
const profileOf = async (c: Customer) =>
  (await db().select().from(customerProfiles).where(eq(customerProfiles.userId, c.id)))[0];
const refusalOf = async (c: Customer) =>
  (await db().select().from(ageRefusals).where(eq(ageRefusals.userId, c.id)))[0];
const shopsOf = async (c: Customer) =>
  (await db().select().from(memberships).where(eq(memberships.userId, c.id))).filter(
    (m) => m.leftAt === null,
  );
const AGREED = { termsVersion: TERMS_OF_USE_VERSION, termsAgreedAt: new Date() };

/** A customer from before this release: a profile without a terms version and without the 18+ flag. */
async function existing(
  over: Parameters<typeof makeCustomerProfile>[1] = {},
  phone = "+447400123456",
) {
  const c = await customer();
  await makeCustomerProfile(c.id, over);
  await setCustomerPhone(c.id, phone);
  return c;
}
const asksOf = (c: Customer, shop: Shop) =>
  joinAsks(mintCustomerScope({ userId: c.id }), { id: shop.id, country: shop.country });
const refused = (code: string, message?: string) => ({
  ok: false,
  error: { code, ...(message ? { message } : {}) },
});

describe("[IC-4] the Terms of Use at joining", () => {
  it("first join: the version and time are stored; a second shop doesn't ask; a new version asks once", async () => {
    const c = await customer();
    const [first, second, third, fourth] = [
      await shopIn("GB"),
      await shopIn("GB"),
      await shopIn("GB"),
      await shopIn("GB"),
    ];
    expect((await asksOf(c, first)).termsVersion).toBe(TERMS_OF_USE_VERSION);
    expect(await call(c, first, "07400 123456")).toMatchObject({ ok: true });
    const stored = await profileOf(c);
    expect(stored?.termsVersion).toBe(TERMS_OF_USE_VERSION);
    expect(Math.abs(Date.now() - (stored?.termsAgreedAt?.getTime() ?? 0))).toBeLessThan(60_000);

    const unasked = { top: { termsVersion: null, born: null } };
    expect((await asksOf(c, second)).termsVersion).toBeNull();
    expect(await call(c, second, "", unasked)).toMatchObject({ ok: true });
    expect((await profileOf(c))?.termsAgreedAt).toEqual(stored?.termsAgreedAt);

    await db()
      .update(customerProfiles)
      .set({ termsVersion: "2026-01-01", termsAgreedAt: new Date("2026-01-02T10:00:00Z") })
      .where(eq(customerProfiles.userId, c.id));
    expect((await asksOf(c, third)).termsVersion).toBe(TERMS_OF_USE_VERSION);
    expect(await call(c, third, "", unasked)).toMatchObject(refused("CONFLICT", RELOAD_TO_JOIN));
    expect(await shopsOf(c)).toHaveLength(2);
    expect(await call(c, third, "")).toMatchObject({ ok: true });
    expect((await profileOf(c))?.termsVersion).toBe(TERMS_OF_USE_VERSION);
    expect(await call(c, fourth, "", unasked)).toMatchObject({ ok: true });
  });

  it.each(["GB", "SA"] as const)(
    "an old open page without the box, and one with an older wording, are refused at a %s shop; nothing is written",
    async (country) => {
      countries(true);
      const c = await customer();
      const shop = await shopIn(country);
      expect(
        await call(c, shop, "+447400123456", { top: { termsVersion: undefined, born: undefined } }),
      ).toMatchObject(refused("CONFLICT", RELOAD_TO_JOIN));
      expect(
        await call(c, shop, "+447400123456", { top: { termsVersion: "2026-01-01" } }),
      ).toMatchObject(refused("CONFLICT", CONSENT_OUTDATED));
      expect(await traces(c)).toEqual(NO_TRACE);
    },
  );
});

describe("[IC-4] 18 and over outside the UK", () => {
  it.each(["SA", "IN", "PK"] as const)(
    "a %s shop: a new adult joins, a new under-18 or under-13 leaves nothing but the sign-in account",
    async (country) => {
      countries(true);
      const shop = await shopIn(country);
      const adult = await customer();
      expect(await asksOf(adult, shop)).toMatchObject({ needsProfile: true, age: "adult" });
      // 18 this very month counts; the 13+ box isn't on that sheet.
      expect(
        await call(adult, shop, "+447400123456", {
          top: { born: aged(18) },
          profile: { over13: undefined },
        }),
      ).toMatchObject({ ok: true, data: { firstJoin: true } });
      expect((await profileOf(adult))?.isAdultConfirmed).toBe(true);
      expect(await shopsOf(adult)).toHaveLength(1);

      for (const [years, message] of [
        [17, AGE_MESSAGES.joinShop(country)],
        [12, AGE_MESSAGES.under13],
      ] as const) {
        const minor = await customer();
        const res = await call(minor, shop, "+447400123456", { top: { born: aged(years) } });
        expect(res).toMatchObject({
          ...refused("FORBIDDEN", message),
          error: { fieldErrors: { born: [message] } },
        });
        expect(JSON.stringify(res)).not.toContain(String(aged(years).year));
        expect(await traces(minor)).toEqual(NO_TRACE);
      }
    },
  );

  it("the join's own transaction keeps nothing of a new under-18 either, without the step before it (M5)", async () => {
    const c = await customer();
    const scope = mintCustomerScope({ userId: c.id });
    const shop = await shopIn("SA");
    const join = transaction(scope, (tx) =>
      joinShop(
        scope,
        {
          shopCode: shop.shopCode,
          marketingOptIn: true,
          consentVersion: MARKETING_CONSENT_VERSION,
          consentShopName: shop.name,
          phoneCountries: ["GB"],
          termsVersion: TERMS_OF_USE_VERSION,
          born: aged(17),
          profile: { fullName: "Sam", phone: "+447400123456", birthday: null, over13: true },
        },
        tx,
      ),
    );
    await expect(join).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await traces(c)).toEqual(NO_TRACE);
  });

  it("no answer, or one that can't be a birth month, is asked for again; nothing is written", async () => {
    countries(true);
    const c = await customer();
    const shop = await shopIn("SA");
    for (const born of [null, aged(-1), aged(130)])
      expect(await call(c, shop, "0501234567", { top: { born } })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", fieldErrors: { born: [AGE_MESSAGES.invalid] } },
      });
    expect(await traces(c)).toEqual(NO_TRACE);
  });

  it("a foreign number at a UK shop needs 18+, typed now or stored before; a UK number needs only the 13+ box", async () => {
    countries(true);
    const shop = await shopIn("GB");
    const c = await customer();
    expect((await asksOf(c, shop)).age).toBe("over13");
    expect(await call(c, shop, "+966501234567", { top: { born: null } })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { born: [AGE_MESSAGES.invalid] } },
    });
    expect(await call(c, shop, "+966501234567", { top: { born: aged(17) } })).toMatchObject(
      refused("FORBIDDEN", AGE_MESSAGES.joinNumber),
    );
    expect(await call(c, shop, "07400 123456", { profile: { over13: undefined } })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { "profile.over13": [OVER_13_REQUIRED] } },
    });
    expect(await traces(c)).toEqual(NO_TRACE);
    expect(await call(c, shop, "07400 123456", { top: { born: null } })).toMatchObject({
      ok: true,
    });
    expect((await profileOf(c))?.isAdultConfirmed).toBe(false);

    const abroad = await existing({}, "+966501234567");
    expect((await asksOf(abroad, shop)).age).toBe("adult");
    expect(await call(abroad, shop, "", { top: { born: null } })).toMatchObject(
      refused("VALIDATION"),
    );
    expect(await call(abroad, shop, "")).toMatchObject({ ok: true });
    expect((await profileOf(abroad))?.isAdultConfirmed).toBe(true);
  });

  it("a UK member under 18: refused abroad, the answer is kept and locks; UK shops stay as they were", async () => {
    countries(true);
    const uk = await shopIn("GB");
    const saudi = await shopIn("SA");
    const c = await existing();
    await makeMembership(c.id, uk.id);
    expect(await asksOf(c, saudi)).toMatchObject({ needsProfile: false, age: "adult" });
    // Refused for the wording first: the answer isn't used, so nothing is kept.
    expect(await call(c, saudi, "", { top: { born: aged(16), termsVersion: null } })).toMatchObject(
      refused("CONFLICT", RELOAD_TO_JOIN),
    );
    expect(await refusalOf(c)).toBeUndefined();

    const words = AGE_MESSAGES.joinShop("SA");
    expect(await call(c, saudi, "", { top: { born: aged(16) } })).toMatchObject(
      refused("FORBIDDEN", words),
    );
    expect(await refusalOf(c)).toBeDefined();
    // Locked: an adult's answer, or none, gets the refusal and not the question.
    expect(await asksOf(c, saudi)).toMatchObject({ age: "locked", refusal: words });
    for (const born of [aged(30), null])
      expect(await call(c, saudi, "", { top: { born } })).toMatchObject(
        refused("FORBIDDEN", words),
      );
    expect((await shopsOf(c)).map((m) => m.shopId)).toEqual([uk.id]);
    expect(await call(c, await shopIn("GB"), "")).toMatchObject({ ok: true });
  });

  it("already confirmed: not asked. A current member abroad scans again unasked; after leaving, a rejoin asks", async () => {
    countries(true);
    const shop = await shopIn("PK");
    const confirmed = await existing({
      ...AGREED,
      isAdultConfirmed: true,
      adultConfirmedAt: new Date(),
    });
    const unasked = { top: { termsVersion: null, born: null } };
    expect(await asksOf(confirmed, shop)).toMatchObject({ termsVersion: null, age: "none" });
    expect(await call(confirmed, shop, "", unasked)).toMatchObject({ ok: true });

    const before = await existing();
    const m = await makeMembership(before.id, shop.id);
    expect(await asksOf(before, shop)).toMatchObject({ termsVersion: null, age: "none" });
    expect(await call(before, shop, "", unasked)).toMatchObject({
      ok: true,
      data: { firstJoin: false },
    });
    expect((await profileOf(before))?.termsVersion).toBeNull();

    await db().update(memberships).set({ leftAt: new Date() }).where(eq(memberships.id, m.id));
    expect(await call(before, shop, "", unasked)).toMatchObject(refused("CONFLICT"));
    expect(await call(before, shop, "", { top: { born: null } })).toMatchObject(
      refused("VALIDATION"),
    );
    expect(await call(before, shop, "")).toMatchObject({
      ok: true,
      data: { firstJoin: true, membershipId: m.id },
    });
    expect((await profileOf(before))?.isAdultConfirmed).toBe(true);
  });

  it("two first joins at once give one profile and both memberships", async () => {
    countries(true);
    const c = await customer();
    const both = [await shopIn("SA"), await shopIn("IN")];
    const res = await Promise.all(both.map((s) => call(c, s, "+966501234567")));
    expect(res.map((r) => r.ok)).toEqual([true, true]);
    expect(await shopsOf(c)).toHaveLength(2);
    expect((await profileOf(c))?.isAdultConfirmed).toBe(true);
  });

  it("joining and the age check share 10 answers an hour; a join that uses no answer isn't counted", async () => {
    countries(true);
    const c = await customer();
    const shop = await shopIn("SA");
    expect(await call(c, shop, "0501234567", { top: { termsVersion: null } })).toMatchObject(
      refused("CONFLICT"),
    );
    for (let i = 0; i < 5; i++) {
      expect(await call(c, shop, "0501234567", { top: { born: aged(17) } })).toMatchObject(
        refused("FORBIDDEN"),
      );
      await runAsPrincipal(c.principal, () => confirmAdultAction(aged(17)));
    }
    expect(await call(c, shop, "0501234567")).toMatchObject(refused("RATE_LIMITED"));
    expect(await traces(c)).toEqual(NO_TRACE);
    expect(await call(c, await shopIn("GB"), "07400 123456")).toMatchObject({ ok: true });
  });
});
