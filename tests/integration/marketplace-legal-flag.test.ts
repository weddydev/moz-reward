import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_PAGES } from "@/content/legal";
import { mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { featureFlags } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { isEnabled, setFlag } from "@/server/services/flags";
import { makeAdmin, makeUser } from "../fixtures/factories";

const KEY = "marketplace";
const { "reporting-and-complaints": _gone, ...withoutReporting } = LEGAL_PAGES;

async function adminScope() {
  const user = await makeUser();
  await makeAdmin(user.id, "owner");
  return mintAdminScope({ userId: user.id, role: "owner" });
}

const stored = async (): Promise<boolean | undefined> =>
  (await db().select().from(featureFlags).where(eq(featureFlags.key, KEY)))[0]?.enabled;

/**
 * P4-05 (C-213, COMPLIANCE §4): the marketplace can't be on in production while one of its legal pages is missing.
 * The toggle is refused with the reason and nothing is written; a read is off whatever the DB row or env says. With
 * every page present, production turns it on like any flag (P4-01's hard force-off is gone).
 */
describe("[P4-05] marketplace flag guard against the real DB", () => {
  beforeEach(async () => {
    await db().delete(featureFlags).where(eq(featureFlags.key, KEY));
    vi.stubEnv("FLAG_MARKETPLACE", "");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db().delete(featureFlags).where(eq(featureFlags.key, KEY));
  });

  it("production with a page missing: turning it on is refused with the reason, and nothing is stored", async () => {
    const scope = await adminScope();
    vi.stubEnv("APP_ENV", "production");
    const refused = await setFlag(
      scope,
      { key: KEY, enabled: true },
      undefined,
      withoutReporting,
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isAppError(refused) && refused.code).toBe("CONFLICT");
    expect(refused instanceof Error && refused.message).toBe(
      "The marketplace can't be turned on until its legal pages are live. Missing: /legal/reporting-and-complaints.",
    );
    expect(await stored()).toBeUndefined();
    // Turning it off is always allowed.
    expect(await setFlag(scope, { key: KEY, enabled: false }, undefined, withoutReporting)).toEqual(
      {
        key: KEY,
        enabled: false,
      },
    );
    expect(await stored()).toBe(false);
  });

  it("production with a page missing: a row left on and FLAG_MARKETPLACE=true still read as off", async () => {
    const scope = await adminScope();
    await setFlag(scope, { key: KEY, enabled: true });
    vi.stubEnv("APP_ENV", "production");
    expect(await isEnabled(KEY, withoutReporting)).toBe(false);
    vi.stubEnv("FLAG_MARKETPLACE", "true");
    expect(await isEnabled(KEY, withoutReporting)).toBe(false);
    expect(await isEnabled(KEY)).toBe(true);
  });

  it("production with every page: the toggle works and the read follows the DB (no hard guard)", async () => {
    const scope = await adminScope();
    vi.stubEnv("APP_ENV", "production");
    await setFlag(scope, { key: KEY, enabled: true });
    expect(await stored()).toBe(true);
    expect(await isEnabled(KEY)).toBe(true);
    vi.stubEnv("FLAG_MARKETPLACE", "off");
    expect(await isEnabled(KEY)).toBe(false);
  });

  it("staging with a page missing: allowed (the drafts are reviewed there)", async () => {
    const scope = await adminScope();
    vi.stubEnv("APP_ENV", "staging");
    await setFlag(scope, { key: KEY, enabled: true }, undefined, withoutReporting);
    expect(await stored()).toBe(true);
  });
});
