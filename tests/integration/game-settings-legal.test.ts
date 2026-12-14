import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as LegalModule from "@/content/legal";
import { LEGAL_PAGES } from "@/content/legal";
import { saveGameRewardSettingsAction } from "@/features/game/actions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { gameRewardSettings } from "@/server/db/schema";
import { gameRulesProblem } from "@/server/services/flags";
import { makeProgramme, makeShop, makeStaff, makeUser } from "@/server/testing/factories";

// The registry the app reads, made editable for this file: a test removes or signs off the Game Rules page and puts
// it back after (the action's guard reads the registry at call time).
vi.mock("@/content/legal", async (importOriginal) => {
  const real = await importOriginal<typeof LegalModule>();
  return { ...real, LEGAL_PAGES: { ...real.LEGAL_PAGES } };
});

const pages = LEGAL_PAGES as Record<string, (typeof LEGAL_PAGES)[string]>;
const gameRules = pages["game-rules"];
if (!gameRules) throw new Error("the Game Rules page is in the registry");

const MISSING =
  "Game rewards can't be turned on until the Game Rules page is live. Missing: /legal/game-rules.";
const DRAFT =
  "Game rewards can't be turned on until the Game Rules page is signed off. Still a draft (H-74): /legal/game-rules.";

async function ownerOfNewShop() {
  const [shop, user] = await Promise.all([makeShop({ status: "active" }), makeUser()]);
  await Promise.all([makeStaff(shop.id, user.id, "owner"), makeProgramme(shop.id, 1_000)]);
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
  });
  const save = (enabled: boolean) =>
    runAsPrincipal(principal, () =>
      saveGameRewardSettingsAction({ shopId: shop.id, enabled, threshold: 20, bonusGold: 10 }),
    );
  const stored = async () =>
    (await db().select().from(gameRewardSettings).where(eq(gameRewardSettings.shopId, shop.id)))[0];
  return { save, stored };
}

/**
 * P5-05 (C-308, COMPLIANCE §5): no production shop turns game rewards on while the Game Rules page is missing or still
 * a draft (H-74 not signed off); the settings action refuses with the reason and writes nothing, like P4-05's
 * marketplace flag guard. Turning rewards off is always allowed; staging and the laptops are unaffected.
 */
describe("[P5-05] game rewards wait for the Game Rules page (C-308)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    pages["game-rules"] = gameRules;
  });

  it("production with the page removed: switching rewards on is refused with the reason, nothing stored; off is allowed", async () => {
    const { save, stored } = await ownerOfNewShop();
    vi.stubEnv("APP_ENV", "production");
    delete pages["game-rules"];
    expect(await save(true)).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: MISSING },
    });
    expect(await stored()).toBeUndefined();
    expect(await save(false)).toMatchObject({ ok: true, data: { enabled: false } });
    expect((await stored())?.enabled).toBe(false);
  });

  it("production with the page still a draft (as shipped): refused with the sign-off reason", async () => {
    const { save, stored } = await ownerOfNewShop();
    vi.stubEnv("APP_ENV", "production");
    expect(gameRules.draft).toBe(true);
    expect(await save(true)).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: DRAFT },
    });
    expect(await stored()).toBeUndefined();
  });

  it("production once the page is signed off: rewards switch on like any setting", async () => {
    const { save, stored } = await ownerOfNewShop();
    vi.stubEnv("APP_ENV", "production");
    pages["game-rules"] = { ...gameRules, draft: false };
    expect(await save(true)).toMatchObject({ ok: true, data: { enabled: true } });
    expect((await stored())?.enabled).toBe(true);
  });

  it("staging and test are unaffected, even with the page removed", async () => {
    delete pages["game-rules"];
    for (const env of ["staging", "test"]) {
      vi.stubEnv("APP_ENV", env);
      expect(gameRulesProblem(), env).toBeNull();
      const { save, stored } = await ownerOfNewShop();
      expect(await save(true), env).toMatchObject({ ok: true, data: { enabled: true } });
      expect((await stored())?.enabled, env).toBe(true);
    }
  });

  it("the guard itself: missing, empty or draft pages each give their reason in production; never throws", () => {
    const prod = { APP_ENV: "production" };
    const { "game-rules": _gone, ...without } = LEGAL_PAGES;
    expect(gameRulesProblem(prod, without)).toBe(MISSING);
    expect(
      gameRulesProblem(prod, { ...LEGAL_PAGES, "game-rules": { ...gameRules, sections: [] } }),
    ).toBe(MISSING);
    expect(gameRulesProblem(prod, LEGAL_PAGES)).toBe(DRAFT);
    expect(
      gameRulesProblem(prod, { ...LEGAL_PAGES, "game-rules": { ...gameRules, draft: false } }),
    ).toBeNull();
    expect(gameRulesProblem({ APP_ENV: "staging" }, without)).toBeNull();
  });
});
