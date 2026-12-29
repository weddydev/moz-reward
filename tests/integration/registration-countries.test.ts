import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateApplicationAction } from "@/features/admin/applications/actions";
import { SHOP_TERMS_VERSION } from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import { COMPANY_NUMBER_MESSAGE, PIN_REQUIRED } from "@/lib/registration";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { applications, shops } from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import type { AppError } from "@/server/errors";
import type * as PostcodesModule from "@/server/integrations/postcodes";
import { TURNSTILE_BYPASS_TOKEN } from "@/server/security/turnstile";
import { type ApplicationSubmission, submitApplication } from "@/server/services/registration";
import { testEmail } from "../fixtures/auth";
import {
  activate,
  activation,
  activationIn,
  admin,
  makeApplication,
  setSettings,
} from "../support/billing";

/**
 * [DI-01] A shop outside the UK (phase DI, the international demo): the country rules of `/join` against the real
 * database and limiter, the countries switched by the env (IC-1) (`vi.stubEnv`, read at call time), and the approval copying the
 * applications.country column (security design check M2, L8).
 */
const lookups = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/server/integrations/postcodes", async (importOriginal) => {
  const actual = await importOriginal<typeof PostcodesModule>();
  return {
    ...actual,
    lookupPostcode: (...args: Parameters<typeof actual.lookupPostcode>) => {
      lookups.calls += 1;
      return actual.lookupPostcode(...args);
    },
  };
});
vi.mock("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
const appEnv = vi.hoisted(() => ({ production: false }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return {
    ...actual,
    env: () =>
      appEnv.production ? { ...actual.env(), APP_ENV: "production" as const } : actual.env(),
  };
});

let ipSeq = 0;
const freshIp = () => `203.0.113.${String((ipSeq++ % 250) + 1)}`;

const PLACES = {
  SA: { phone: "011 234 5678", pin: { lat: 24.7136, lng: 46.6753 }, town: "Riyadh" },
  IN: { phone: "011 2345 6789", pin: { lat: 28.6139, lng: 77.209 }, town: "New Delhi" },
  PK: { phone: "021 3456 7890", pin: { lat: 24.8607, lng: 67.0011 }, town: "Karachi" },
} as const;

const abroad = (
  country: keyof typeof PLACES,
  over: Partial<ApplicationSubmission> = {},
): ApplicationSubmission => ({
  submissionId: newId(),
  termsVersion: SHOP_TERMS_VERSION,
  country,
  businessName: `Demo Shop ${country}`,
  tradingName: "",
  category: "cafe",
  ownerName: "Demo Owner",
  email: testEmail(`di01-${country.toLowerCase()}`),
  phone: PLACES[country].phone,
  addressLine1: "1 King Road",
  addressLine2: "",
  town: PLACES[country].town,
  postcode: "",
  pin: PLACES[country].pin,
  googleBusinessLink: "",
  companiesHouseNumber: "",
  plan: "monthly",
  termsAccepted: true,
  ...over,
});

const submit = (input: ApplicationSubmission) =>
  submitApplication(input, { ip: freshIp(), turnstileToken: TURNSTILE_BYPASS_TOKEN });

async function refusal(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    return err as AppError;
  }
  throw new Error("expected the submit to be refused");
}

const rowFor = async (email: string) => {
  const [row] = await db()
    .select({ country: applications.country, payload: applications.payload })
    .from(applications)
    .where(eq(applications.email, email.toLowerCase()));
  return row;
};

beforeEach(() => {
  lookups.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  appEnv.production = false;
});

describe("[DI-01] /join outside the UK", () => {
  it("[IC-1] no country on: a Saudi application is refused on its country field, and nothing is stored", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "");
    const input = abroad("SA");
    const err = await refusal(submit(input));
    expect(err.code).toBe("VALIDATION");
    expect(err.fieldErrors?.["country"]?.[0]).toBe("Choose the country your shop is in.");
    expect(await rowFor(input.email)).toBeUndefined();
    expect(lookups.calls).toBe(0);
  });

  it("[IC-1] all on: Saudi, Indian and Pakistani shops apply with no postal code, and postcodes.io is never called", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    for (const country of ["SA", "IN", "PK"] as const) {
      const input = abroad(country);
      expect(await submit(input)).toEqual({ status: "received" });
      const row = await rowFor(input.email);
      expect(row?.country, country).toBe(country);
      expect(row?.payload.postcode).toBeNull();
      expect(row?.payload.pin).toEqual(PLACES[country].pin);
      expect(row?.payload).not.toHaveProperty("country");
    }
    expect(lookups.calls).toBe(0);
  });

  it("keeps a typed postal code in the country's shape, still without a lookup", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    const input = abroad("IN", { postcode: "110 001" });
    expect(await submit(input)).toEqual({ status: "received" });
    expect((await rowFor(input.email))?.payload.postcode).toBe("110001");
    const bad = await refusal(submit(abroad("SA", { postcode: "1234" })));
    expect(bad.fieldErrors?.["postcode"]?.[0]).toMatch(/5-digit postal code/);
    expect(lookups.calls).toBe(0);
  });

  it("[IC-1] SA and PK on: an Indian application is refused by the server; DEMO_MODE alone opens nothing", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,PK");
    expect(await submit(abroad("PK"))).toEqual({ status: "received" });
    const india = await refusal(submit(abroad("IN")));
    expect(india.fieldErrors?.["country"]?.[0]).toBe("Choose the country your shop is in.");
    vi.stubEnv("SHOP_COUNTRIES", "");
    vi.stubEnv("DEMO_MODE", "1");
    const demo = await refusal(submit(abroad("PK")));
    expect(demo.fieldErrors?.["country"]?.[0]).toBe("Choose the country your shop is in.");
  });

  it("asks for the pin, and refuses one outside the country", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    const none = await refusal(submit(abroad("SA", { pin: null })));
    expect(none.fieldErrors?.["pin"]?.[0]).toBe(PIN_REQUIRED);
    const away = await refusal(submit(abroad("PK", { pin: { lat: 51.5074, lng: -0.1278 } })));
    expect(away.fieldErrors?.["pin"]?.[0]).toBe("The pin isn't in Pakistan.");
  });

  it("refuses a tampered country with every country on", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    for (const country of ["US", "sa", "", "GBR"]) {
      const err = await refusal(submit(abroad("SA", { country })));
      expect(err.fieldErrors?.["country"]?.[0], country).toBe(
        "Choose the country your shop is in.",
      );
    }
  });

  it("a company registration number is free text outside the UK", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    const input = abroad("IN", { companiesHouseNumber: "U72900KA2010PTC123456" });
    expect(await submit(input)).toEqual({ status: "received" });
    const err = await refusal(submit(abroad("SA", { companiesHouseNumber: "<script>" })));
    expect(err.fieldErrors?.["companiesHouseNumber"]?.[0]).toBe(COMPANY_NUMBER_MESSAGE);
  });

  it("back to the UK, the UK rules run again: the postcode is looked up and required", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    const uk = abroad("SA", {
      country: "GB",
      phone: "07911 123456",
      postcode: "nw1 7jr",
      pin: null,
      town: "London",
    });
    expect(await submit(uk)).toEqual({ status: "received" });
    expect((await rowFor(uk.email))?.country).toBe("GB");
    expect(lookups.calls).toBe(1);
    const noPostcode = await refusal(submit({ ...uk, submissionId: newId(), postcode: "" }));
    expect(noPostcode.fieldErrors?.["postcode"]).toBeDefined();
  });
});

describe("[DI-01] approval copies the country", () => {
  let finance: AdminScope;
  beforeEach(async () => {
    finance = await admin("finance");
    await setSettings();
  });

  it("[IC-1] each country that is on becomes the shop's country, on production too; a hand-written payload country has no effect", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    appEnv.production = true;
    for (const country of ["SA", "IN", "PK"] as const) {
      const app = await makeApplication({
        country,
        payload: { postcode: null, country: "GB", pin: PLACES[country].pin },
      });
      const done = await activate(finance, activationIn(country, app.id));
      const [shop] = await db()
        .select({ country: shops.country, postcode: shops.postcode })
        .from(shops)
        .where(eq(shops.id, done.shopId));
      expect(shop, country).toEqual({ country, postcode: null });
    }
    const uk = await makeApplication({ payload: { country: "SA" } });
    const ukDone = await activate(finance, activation(uk.id));
    const [ukShop] = await db()
      .select({ country: shops.country })
      .from(shops)
      .where(eq(shops.id, ukDone.shopId));
    expect(ukShop?.country).toBe("GB");
  });

  it("[IC-1] a country that is off can't be approved, by the service or the action, and nothing is written (L1)", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,PK");
    const app = await makeApplication({ country: "IN", payload: { postcode: null } });
    let err: AppError | undefined;
    try {
      await activate(finance, activation(app.id));
    } catch (e) {
      err = e as AppError;
    }
    expect(err?.message).toBe("Shops in India are switched off.");
    const sessionId = `sess-${newId()}`;
    const principal = await loadPrincipal({
      userId: finance.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const answer = await runAsPrincipal({ ...principal, sessionId }, () =>
      activateApplicationAction(activation(app.id)),
    );
    expect(answer).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", message: "Shops in India are switched off." },
    });
    const [row] = await db()
      .select({ status: applications.status })
      .from(applications)
      .where(eq(applications.id, app.id));
    expect(row?.status).toBe("pending");
  });
});

describe("[P5-11] the country checks of 0145", () => {
  it("are validated (0158), and refuse a country outside the registry", async () => {
    const rows = await db().execute<{ conname: string; convalidated: boolean }>(sql`
      SELECT conname, convalidated FROM pg_constraint
      WHERE conname IN ('shops_country', 'applications_country') ORDER BY conname`);
    expect([...rows]).toEqual([
      { conname: "applications_country", convalidated: true },
      { conname: "shops_country", convalidated: true },
    ]);
    const app = await makeApplication({});
    await expect(
      db().execute(sql`UPDATE applications SET country = 'FR' WHERE id = ${app.id}`),
    ).rejects.toMatchObject({
      cause: { code: "23514", constraint_name: "applications_country" },
    });
  });
});
