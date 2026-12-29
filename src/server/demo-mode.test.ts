import { afterEach, describe, expect, it, vi } from "vitest";
import type * as TestApi from "@/server/testing/test-api";

vi.mock("server-only", () => ({}));
const headers = vi.fn();
let tokenOk = false;
/** "real": the real `testTokenPresent` (APP_ENV and the token derived from AUTH_SECRET), not the switch above. */
let tokenCheck: "mock" | "real" = "mock";
const envState = { APP_ENV: "test", AUTH_SECRET: "di-04-unit-secret-di-04-unit-secret" };
vi.mock("next/headers", () => ({ headers }));
vi.mock("@/server/env", () => ({ env: () => envState }));
vi.mock("@/server/testing/test-api", async (importActual) => {
  const real = await importActual<typeof TestApi>();
  return {
    testTokenPresent: (h: Headers) => (tokenCheck === "real" ? real.testTokenPresent(h) : tokenOk),
  };
});
vi.mock("@/server/services/flags", () => ({ isEnabled: vi.fn() }));

const { TEST_API_HEADER, testApiToken } = await import("@/lib/test-api-token");
const {
  demoMode,
  demoModeForRequest,
  DEMO_MODE_TEST_FLAG,
  SHOP_COUNTRIES_TEST_FLAG,
  shopCountries,
  shopCountriesForRequest,
} = await import("./demo-mode");
const ALL = ["GB", "SA", "IN", "PK"];

describe("[DI-01] the demo-mode switch", () => {
  it('is on only for DEMO_MODE="1", and never with APP_ENV=production', () => {
    expect(demoMode({ APP_ENV: "staging", DEMO_MODE: "1" })).toBe(true);
    expect(demoMode({ APP_ENV: "staging" })).toBe(false);
    expect(demoMode({ APP_ENV: "staging", DEMO_MODE: "true" })).toBe(false);
    expect(demoMode({ APP_ENV: "production", DEMO_MODE: "1" })).toBe(false);
  });
});

describe("[IC-1] the switch per country", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("follows SHOP_COUNTRIES alone, production included; DEMO_MODE opens no country", () => {
    expect(shopCountries({ APP_ENV: "staging", DEMO_MODE: "1" })).toEqual(["GB"]);
    expect(shopCountries({ APP_ENV: "production", SHOP_COUNTRIES: "SA,IN,PK" })).toEqual(ALL);
    expect(shopCountries({ APP_ENV: "staging", SHOP_COUNTRIES: "SA,PK" })).toEqual([
      "GB",
      "SA",
      "PK",
    ]);
  });

  it("a bad list at call time gives the codes it knows, else the UK alone", () => {
    expect(shopCountries({ SHOP_COUNTRIES: "sa,FR" })).toEqual(["GB"]);
    expect(shopCountries({ SHOP_COUNTRIES: "FR,IN,IN" })).toEqual(["GB", "IN"]);
  });

  it("reads the request first, so no page is prerendered with the build's setting", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    headers.mockResolvedValue(new Headers());
    headers.mockClear();
    expect(await shopCountriesForRequest()).toEqual(ALL);
    expect(headers).toHaveBeenCalledTimes(1);
  });

  it("E2E: `shop-countries` opens all three without the badge, `demo-mode` opens both; no token, nothing", async () => {
    vi.stubEnv("SHOP_COUNTRIES", "");
    vi.stubEnv("DEMO_MODE", "");
    const flag = (v: string) => headers.mockResolvedValue(new Headers({ "x-test-flags": v }));
    tokenOk = true;
    flag(SHOP_COUNTRIES_TEST_FLAG);
    expect(await shopCountriesForRequest()).toEqual(ALL);
    expect(await demoModeForRequest()).toBe(false);
    flag(DEMO_MODE_TEST_FLAG);
    expect(await shopCountriesForRequest()).toEqual(ALL);
    expect(await demoModeForRequest()).toBe(true);
    flag("game_paused");
    expect(await shopCountriesForRequest()).toEqual(["GB"]);
    tokenOk = false;
    flag(SHOP_COUNTRIES_TEST_FLAG);
    expect(await shopCountriesForRequest()).toEqual(["GB"]);
  });
});

describe("[DI-01] the E2E override (x-test-flags, behind the test-API walls)", () => {
  const withHeader = (v?: string) =>
    headers.mockResolvedValue(new Headers(v === undefined ? {} : { "x-test-flags": v }));

  it("always reads the request, so a page using it renders per request (security check M1)", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    withHeader();
    headers.mockClear();
    expect(await demoModeForRequest()).toBe(true);
    expect(headers).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it("turns it on only with the token and the exact flag name", async () => {
    vi.stubEnv("DEMO_MODE", "");
    tokenOk = true;
    withHeader(DEMO_MODE_TEST_FLAG);
    expect(await demoModeForRequest()).toBe(true);
    withHeader("demo-modes, DEMO-MODE");
    expect(await demoModeForRequest()).toBe(false);
    withHeader();
    expect(await demoModeForRequest()).toBe(false);
    tokenOk = false; // no token, or APP_ENV other than test (testTokenPresent checks both)
    withHeader(DEMO_MODE_TEST_FLAG);
    expect(await demoModeForRequest()).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("[DI-04] the E2E override with the real test-API check (DI-01 review LOW)", () => {
  it("a valid token and the flag turn it on only with APP_ENV=test; APP_ENV=staging stays off", async () => {
    vi.stubEnv("DEMO_MODE", "");
    tokenCheck = "real";
    const valid = new Headers({
      [TEST_API_HEADER]: testApiToken(envState.AUTH_SECRET),
      "x-test-flags": DEMO_MODE_TEST_FLAG,
    });
    headers.mockResolvedValue(valid);
    envState.APP_ENV = "test";
    expect(await demoModeForRequest()).toBe(true);
    envState.APP_ENV = "staging";
    expect(await demoModeForRequest()).toBe(false);
    envState.APP_ENV = "test";
    headers.mockResolvedValue(
      new Headers({ [TEST_API_HEADER]: "0".repeat(64), "x-test-flags": DEMO_MODE_TEST_FLAG }),
    );
    expect(await demoModeForRequest()).toBe(false);
    tokenCheck = "mock";
    vi.unstubAllEnvs();
  });
});
