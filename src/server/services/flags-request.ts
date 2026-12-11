import "server-only";
import { headers as requestHeaders } from "next/headers";
import { testTokenPresent } from "@/server/testing/test-api";
import { type FlagKey, isEnabled } from "./flags";

/**
 * A flag read for one page request, with an E2E override (FOLLOWUPS P4-B close S3: the paused game had no E2E,
 * because `game_paused` is global and pausing it would stop every other spec's game). Only when APP_ENV=test **and**
 * the request carries the test-API token (the seeding API's two walls, as the admin allowlist override), the
 * `x-test-flags` header names flags that are on for that request alone, so parallel E2E workers don't affect each
 * other. Everywhere else the header is ignored and this is `isEnabled`.
 */
export const TEST_FLAGS_HEADER = "x-test-flags";

/** The flags the header turns on for this request (`tokenOk`: the test-API walls passed). Pure, for its unit test. */
export function forcedOnByTest(h: Headers, tokenOk: boolean): ReadonlySet<string> {
  if (!tokenOk) return new Set();
  const raw = h.get(TEST_FLAGS_HEADER);
  if (!raw || raw.length > 200) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export async function isEnabledForRequest(key: FlagKey): Promise<boolean> {
  try {
    const h = await requestHeaders();
    if (forcedOnByTest(h, testTokenPresent(h)).has(key)) return true;
  } catch {
    // Outside a request: the flag as stored.
  }
  return isEnabled(key);
}
