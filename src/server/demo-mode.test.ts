import { describe, expect, it, vi } from "vitest";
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
const { allowedCountries, demoMode, demoModeForRequest, DEMO_MODE_TEST_FLAG } =
  await import("./demo-mode");

describe("[DI-01] the demo-mode switch", () => {
  it('is on only for DEMO_MODE="1", and never with APP_ENV=production', () => {
    expect(demoMode({ APP_ENV: "staging", DEMO_MODE: "1" })).toBe(true);
    expect(demoMode({ APP_ENV: "staging" })).toBe(false);
    expect(demoMode({ APP_ENV: "staging", DEMO_MODE: "true" })).toBe(false);
    expect(demoMode({ APP_ENV: "production", DEMO_MODE: "1" })).toBe(false);
  });

  it("allows the UK alone when off, the four countries when on", () => {
    expect(allowedCountries(false)).toEqual(["GB"]);
    expect(allowedCountries(true)).toEqual(["GB", "SA", "IN", "PK"]);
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
