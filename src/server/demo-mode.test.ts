import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const headers = vi.fn();
let tokenOk = false;
vi.mock("next/headers", () => ({ headers }));
vi.mock("@/server/testing/test-api", () => ({ testTokenPresent: () => tokenOk }));
vi.mock("@/server/services/flags", () => ({ isEnabled: vi.fn() }));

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
