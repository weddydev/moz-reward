import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { joinShopAction } from "@/features/join/actions";
import type { CountryCode } from "@/lib/countries";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { COUNTRY_CODE_NEEDED, DEMO_MOBILE_ONLY, UK_MOBILE_ONLY } from "@/lib/mobile-copy";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, memberships } from "@/server/db/schema";
import { readOwnProfile } from "@/server/repos/profiles";
import { phoneBlindIndex } from "@/server/security/field-keys";
import { makeShop, makeUser } from "@/server/testing/factories";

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
