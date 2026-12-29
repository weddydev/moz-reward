import { and, desc, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { saveHappyHoursAction, saveLoyaltyProgramme } from "@/features/loyalty/actions";
import { TEMPLATES } from "@/lib/loyalty/programme";
import { runAsPrincipal } from "@/server/authz/principal";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, loyaltyPrograms, shops } from "@/server/db/schema";
import { landingCacheKey, loadShopLanding } from "@/server/services/shop-landing";
import { makeProgramme } from "@/server/testing/factories";
import { authzMatrix, ROLES, world } from "./harness";

/** The latest version of a shop's programme (0 = none), so each run saves on top of whatever is there. */
async function latestVersion(shopId: string): Promise<number> {
  const [row] = await db()
    .select({ version: loyaltyPrograms.version })
    .from(loyaltyPrograms)
    .where(eq(loyaltyPrograms.shopId, shopId))
    .orderBy(desc(loyaltyPrograms.version))
    .limit(1);
  return row?.version ?? 0;
}

let rate = 100;

// Loyalty programme settings (P1-05): the shop's owner only (with TOTP); staff, other shops, customers and
// admins are refused. Each run changes the earn rate so it really saves a version.
authzMatrix("saveLoyaltyProgramme", {
  allow: ["owner_own_shop"],
  run: async (w) => {
    rate += 1;
    return saveLoyaltyProgramme({
      shopId: w.shopA.id,
      baseVersion: await latestVersion(w.shopA.id),
      rules: { ...TEMPLATES.cafe.rules, earnRate: rate },
    });
  },
});

it("[P1-05] saveLoyaltyProgramme writes the version and its audit row in one go", async () => {
  const w = await world();
  const base = await latestVersion(w.shopA.id);
  const res = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveLoyaltyProgramme({
      shopId: w.shopA.id,
      baseVersion: base,
      rules: { ...TEMPLATES.restaurant.rules },
    }),
  );
  expect(res.ok && res.data.kind).toBe("saved");
  const audits = await db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "loyalty_programme.save"), eq(auditLogs.entityId, w.shopA.id)));
  expect(audits.some((a) => (a.meta as { version?: number }).version === base + 1)).toBe(true);
});

it("[P1-05] saveLoyaltyProgramme returns field errors for bad input", async () => {
  const w = await world();
  const baseVersion = await latestVersion(w.shopA.id);
  const res = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveLoyaltyProgramme({
      shopId: w.shopA.id,
      baseVersion,
      rules: { ...TEMPLATES.cafe.rules, ingotSize: 5, mainReward: { text: "" } },
    }),
  );
  expect(res.ok).toBe(false);
  if (!res.ok) {
    expect(res.error.code).toBe("VALIDATION");
    expect(Object.keys(res.error.fieldErrors ?? {})).toEqual(
      expect.arrayContaining(["rules.ingotSize", "rules.mainReward.text"]),
    );
  }
});

it("[P1-08] a saved programme drops the shop's cached landing page, so the reward preview is current (C-50)", async () => {
  const w = await world();
  const [shop] = await db()
    .select({ shopCode: shops.shopCode })
    .from(shops)
    .where(eq(shops.id, w.shopA.id));
  if (!shop) throw new Error("no shop");
  const size = 2_000 + (Date.now() % 50_000);
  await loadShopLanding(shop.shopCode); // primes the 60 s cache
  const key = cacheKey(landingCacheKey(shop.shopCode));
  expect(await cacheRedis().exists(key)).toBe(1);
  const res = await runAsPrincipal(w.principals.owner_own_shop, async () =>
    saveLoyaltyProgramme({
      shopId: w.shopA.id,
      baseVersion: await latestVersion(w.shopA.id),
      // The ingot size applies at once (a reward change waits 14 days' notice, so the preview keeps the old one).
      rules: { ...TEMPLATES.cafe.rules, ingotSize: size },
    }),
  );
  expect(res.ok && res.data.kind).toBe("saved");
  expect(await cacheRedis().exists(key)).toBe(0);
  const fresh = await loadShopLanding(shop.shopCode);
  expect(fresh.kind === "live" && fresh.reward?.ingotSize).toBe(size);
});

let happyStart = 0;

/** A different window each run (so every allowed run saves a version); shop A gets a programme first if it has none. */
async function happyHoursRun(w: Awaited<ReturnType<typeof world>>) {
  if ((await latestVersion(w.shopA.id)) === 0) await makeProgramme(w.shopA.id);
  happyStart = (happyStart + 1) % 20;
  const start = `${String(happyStart).padStart(2, "0")}:00`;
  const end = `${String(happyStart + 1).padStart(2, "0")}:00`;
  return saveHappyHoursAction({
    shopId: w.shopA.id,
    baseVersion: await latestVersion(w.shopA.id),
    happyHours: { paused: false, notify: false, windows: [{ day: 5, start, end, percent: 200 }] },
  });
}

// Happy hour (P3-09): as the programme save, shop A's owner only; staff, owners of other shops (cross-shop),
// customers, admins and visitors are refused.
authzMatrix("saveHappyHoursAction", { allow: ["owner_own_shop"], run: happyHoursRun });

it("[P3-09] saveHappyHoursAction writes the version and its audit row; bad windows get field errors", async () => {
  const w = await world();
  const res = await runAsPrincipal(w.principals.owner_own_shop, () => happyHoursRun(w));
  expect(res.ok && res.data.kind).toBe("saved");
  const version = await latestVersion(w.shopA.id);
  const audits = await db()
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, "loyalty_programme.happy_hours_save"),
        eq(auditLogs.entityId, w.shopA.id),
      ),
    );
  expect(audits.some((a) => (a.meta as { version?: number }).version === version)).toBe(true);

  const bad = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveHappyHoursAction({
      shopId: w.shopA.id,
      baseVersion: version,
      happyHours: {
        paused: false,
        notify: false,
        windows: [
          { day: 5, start: "15:00", end: "17:00", percent: 200 },
          { day: 5, start: "16:00", end: "18:00", percent: 200 },
        ],
      },
    }),
  );
  expect(!bad.ok && bad.error.code).toBe("VALIDATION");
  if (!bad.ok) expect(Object.keys(bad.error.fieldErrors ?? {})).toEqual(["windows.1.start"]);

  const shape = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveHappyHoursAction({
      shopId: w.shopA.id,
      baseVersion: version,
      happyHours: {
        paused: false,
        notify: false,
        windows: [{ day: 5, start: "15:00", end: "17:00", percent: 250 as 200 }],
      },
    }),
  );
  expect(!shape.ok && shape.error.code).toBe("VALIDATION");
});

it("[IC-3] nobody saves hours with a clock for another shop, and an owner only with their own country's", async () => {
  const w = await world();
  if ((await latestVersion(w.shopA.id)) === 0) await makeProgramme(w.shopA.id);
  const before = await latestVersion(w.shopA.id);
  const saveClocked = () =>
    saveHappyHoursAction({
      shopId: w.shopA.id,
      baseVersion: before,
      happyHours: {
        paused: false,
        notify: false,
        windows: [{ day: 5, start: "15:00", end: "17:00", percent: 200 }],
        clock: "SA",
      },
    });
  for (const role of ROLES) {
    const res = await runAsPrincipal(w.principals[role], saveClocked);
    expect(res.ok, role).toBe(false);
    // Shop A is in the UK: its own owner is let in and refused for the clock, everyone else before that.
    if (!res.ok) expect(res.error.code === "VALIDATION", role).toBe(role === "owner_own_shop");
  }
  expect(await latestVersion(w.shopA.id)).toBe(before);

  // Shop A's own state ("on") is never taken from a request.
  const stored = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveHappyHoursAction({
      shopId: w.shopA.id,
      baseVersion: before,
      happyHours: { paused: true, notify: false, windows: [], on: true } as never,
    }),
  );
  expect(!stored.ok && stored.error.code).toBe("VALIDATION");
});
