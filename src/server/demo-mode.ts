import "server-only";
import { headers as requestHeaders } from "next/headers";
import { type CountryCode, COUNTRY_CODES, countriesOn } from "@/lib/countries";
import { forcedOnByTest } from "@/server/services/flags-request";
import { testTokenPresent } from "@/server/testing/test-api";

/**
 * The international demo's switch (phase DI, DECISIONS 21 Dec "International demo"). `DEMO_MODE=1` is staging-only:
 * env validation refuses it in production, and this reads it as off there anyway. Read at call time (not from the
 * cached env), so integration tests switch it with `vi.stubEnv`.
 */
export function demoMode(
  source: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return source.DEMO_MODE === "1" && source.APP_ENV !== "production";
}

/**
 * IC-1: the countries that are on (`SHOP_COUNTRIES`, the UK always), in every environment and apart from `DEMO_MODE`,
 * which opens none. The server decides; a form's own list is only a convenience. "Off" means nobody new: applications,
 * approvals and new phone numbers. Looking up a stored number never asks this. Read at call time, as `demoMode`.
 */
export const shopCountries = (
  source: Readonly<Record<string, string | undefined>> = process.env,
): readonly CountryCode[] => countriesOn(source.SHOP_COUNTRIES);

/** The `x-test-flags` name that turns demo mode on for one E2E request (flags-request.ts's two walls). */
export const DEMO_MODE_TEST_FLAG = "demo-mode";
/** The same for every country without the demo's badge and notice (IC-1); `demo-mode` opens both. */
export const SHOP_COUNTRIES_TEST_FLAG = "shop-countries";

/**
 * Demo mode for this request: the env switch, or (APP_ENV=test with the test-API token only) the E2E override, so
 * one spec can see the demo without changing the shared E2E server. Always reads the request headers
 * first, with no try/catch around it, so a page that asks is rendered per request, never prerendered with the build's env
 * (security design check DI-01, M1). Request scope only (pages and actions); jobs and services use `demoMode()`.
 */
export async function demoModeForRequest(): Promise<boolean> {
  const h = await requestHeaders();
  if (demoMode()) return true;
  return forcedOnByTest(h, testTokenPresent(h)).has(DEMO_MODE_TEST_FLAG);
}

/** `shopCountries()` for this request, with the E2E override. Reads the request headers first, as above. */
export async function shopCountriesForRequest(): Promise<readonly CountryCode[]> {
  const h = await requestHeaders();
  const forced = forcedOnByTest(h, testTokenPresent(h));
  return forced.has(SHOP_COUNTRIES_TEST_FLAG) || forced.has(DEMO_MODE_TEST_FLAG)
    ? COUNTRY_CODES
    : shopCountries();
}
