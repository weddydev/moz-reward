import { and, desc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopCode } from "@/lib/brand";
import { newId } from "@/lib/id";
import { PREMIUM_PHONE_MESSAGE } from "@/lib/shop-settings";
import { londonDate } from "@/lib/time";
import { mintShopScope, type ShopScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  shopClosures,
  shopGallery,
  shopHours,
  shops,
  uploads,
} from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { POSTCODE_UNAVAILABLE_FIXTURE } from "@/server/integrations/postcodes";
import { transaction } from "@/server/repos/_base";
import { readShopLanding } from "@/server/repos/shops";
import { landingCacheKey } from "@/server/services/shop-landing";
import {
  readSettingsPage,
  removeGalleryPhoto,
  removeShopPhoto,
  reorderGalleryPhotos,
  saveBusinessDetails,
  saveClosures,
  saveHours,
  saveLocation,
  saveNotificationPrefs,
  saveProfile,
  PROFILE_CHANGED_MESSAGE,
  saveQuickPicks,
  saveSocialLinks,
  SETTINGS_MESSAGES,
} from "@/server/services/shop-settings";
import { makeShop, makeShopHours, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * P2-05 step C2: the Settings services (PRODUCT §14). Owner only (staff refused by the service and by the 0046
 * guard), every rule checked before anything is written (nothing saved on a failure), each write audited and the
 * landing cache dropped after the commit; hours across midnight, closures (past kept, DST day), the postcode +
 * pin rules with postcodes.io down, and the gallery/photo removals that release their uploads for the sweep.
 */
const IP = "local";
const DENIED = "42501";
const NW1 = { lat: 51.5413, lng: -0.1466 };

async function team(): Promise<{
  shopId: string;
  shopCode: string;
  owner: ShopScope;
  staff: ShopScope;
}> {
  const [shop, owner, staffer] = await Promise.all([makeShop(), makeUser(), makeUser()]);
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
  ]);
  return {
    shopId: shop.id,
    shopCode: shop.shopCode,
    owner: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: staffer.id, shopId: shop.id, role: "staff" }),
  };
}

async function failure(
  run: () => Promise<unknown>,
): Promise<{ code: string; fields?: string[]; message?: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err))
      return { code: err.code, fields: Object.keys(err.fieldErrors ?? {}), message: err.message };
    const e = err as { code?: string; cause?: { code?: string } };
    return { code: e.cause?.code ?? e.code ?? "THROWN" };
  }
  return { code: "NONE" };
}

const shopRow = async (id: string) => {
  const [row] = await db()
    .select()
    .from(shops)
    .where(eq(shops.id, id as never));
  if (!row) throw new Error("no shop");
  return row;
};

const lastAudit = async (shopId: string, action: string) => {
  const [row] = await db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, shopId)))
    .orderBy(desc(auditLogs.at))
    .limit(1);
  return row;
};

async function primeLandingCache(shopCode: string): Promise<void> {
  await cacheRedis().set(cacheKey(landingCacheKey(shopCode)), "{}", "EX", 60);
}
const landingCached = async (shopCode: string) =>
  (await cacheRedis().get(cacheKey(landingCacheKey(shopCode)))) !== null;

const profile = {
  name: "Bean & Leaf",
  tradingName: "",
  category: "bakery",
  description: "Fresh bread daily.",
  phone: "020 7946 0018",
};

describe("[P2-05] settings: read and owner-only", () => {
  it("the owner reads the page: defaults on, hours and upcoming closures only", async () => {
    const t = await team();
    await makeShopHours(
      t.shopId,
      [{ weekday: 1, opens: "09:00", closes: "17:00" }],
      [
        { date: "2026-11-30", note: "Past" },
        { date: "2026-12-25", note: "Christmas" },
      ],
    );
    const page = await readSettingsPage(t.owner, new Date("2026-12-01T10:00:00Z"));
    expect(page.shop).toMatchObject({
      notifyRequests: true,
      notifyOwnerApprovals: true,
      notifyFeedback: true,
      weeklyEmail: true,
    });
    expect(page.hours).toEqual([{ weekday: 1, opens: "09:00", closes: "17:00" }]);
    expect(page.closures).toEqual([{ date: "2026-12-25", note: "Christmas" }]);
    expect(page.gallery).toEqual([]);
    expect(page.today).toBe("2026-12-01");
  });

  it("staff are refused by every service", async () => {
    const t = await team();
    const runs: (() => Promise<unknown>)[] = [
      () => readSettingsPage(t.staff),
      () => saveProfile(t.staff, { ...profile, ip: IP }),
      () => saveHours(t.staff, { rows: [], ip: IP }),
      () => saveClosures(t.staff, { rows: [], ip: IP }),
      () => saveBusinessDetails(t.staff, { googlePlaceId: "", vatNumber: "", ip: IP }),
      () => saveQuickPicks(t.staff, { picks: [], ip: IP }),
      () => saveSocialLinks(t.staff, { links: {}, ip: IP }),
      () =>
        saveNotificationPrefs(t.staff, {
          notifyRequests: false,
          notifyOwnerApprovals: false,
          notifyFeedback: false,
          weeklyEmail: false,
          ip: IP,
        }),
      () =>
        saveLocation(t.staff, {
          addressLine1: "1 A St",
          addressLine2: "",
          town: "",
          postcode: "NW1 7JR",
          pin: null,
          ip: IP,
        }),
      () => reorderGalleryPhotos(t.staff, { ids: [], ip: IP }),
      () => removeGalleryPhoto(t.staff, { galleryId: newId(), ip: IP }),
      () => removeShopPhoto(t.staff, { which: "logo", ip: IP }),
    ];
    for (const run of runs) expect((await failure(run)).code).toBe("FORBIDDEN");
  });

  it("0046 guard: staff can't write the preferences directly; the owner can, but never the status or a photo", async () => {
    const t = await team();
    expect(
      (
        await failure(() =>
          transaction(t.staff, (tx) =>
            tx
              .update(shops)
              .set({ weeklyEmail: false })
              .where(eq(shops.id, t.shopId as never)),
          ),
        )
      ).code,
    ).toBe(DENIED);
    await transaction(t.owner, (tx) =>
      tx
        .update(shops)
        .set({ weeklyEmail: false, notifyFeedback: false })
        .where(eq(shops.id, t.shopId as never)),
    );
    expect(await shopRow(t.shopId)).toMatchObject({ weeklyEmail: false, notifyFeedback: false });
    for (const patch of [
      { status: "suspended" as const },
      { logoUrl: "https://evil.example/x.png" },
    ])
      expect(
        (
          await failure(() =>
            transaction(t.owner, (tx) =>
              tx
                .update(shops)
                .set(patch)
                .where(eq(shops.id, t.shopId as never)),
            ),
          )
        ).code,
      ).toBe(DENIED);
  });
});

describe("[P2-05] settings: profile, business details, quick picks, notifications", () => {
  it("saves the profile (E.164 phone), audits it and drops the landing cache", async () => {
    const t = await team();
    await primeLandingCache(t.shopCode);
    await saveProfile(t.owner, { ...profile, tradingName: "  B&L  ", ip: IP });
    expect(await shopRow(t.shopId)).toMatchObject({
      name: "Bean & Leaf",
      tradingName: "B&L",
      category: "bakery",
      description: "Fresh bread daily.",
      phone: "+442079460018",
    });
    expect(await landingCached(t.shopCode)).toBe(false);
    expect((await lastAudit(t.shopId, "shop.settings.profile"))?.meta).toMatchObject({
      category: "bakery",
    });
  });

  it("[P4-10] a stale tab's Profile save is refused (CONFLICT, 'changed elsewhere') and changes nothing; one tab's saves chain (FOLLOWUPS L130)", async () => {
    const t = await team();
    const loaded = (await saveProfile(t.owner, { ...profile, ip: IP })).profile;
    expect(loaded).toEqual({
      name: "Bean & Leaf",
      tradingName: "",
      category: "bakery",
      description: "Fresh bread daily.",
      phone: "+442079460018",
    });
    // Tab A renames the shop; its answer is the profile its next save is based on.
    const a1 = await saveProfile(t.owner, {
      ...profile,
      name: "Bean & Leaf Two",
      expected: loaded,
      ip: IP,
    });
    expect(a1.profile.name).toBe("Bean & Leaf Two");
    // Tab B still shows the old name: its description save would put "Bean & Leaf" back.
    const before = await shopRow(t.shopId);
    const stale = await failure(() =>
      saveProfile(t.owner, { ...profile, description: "Now with soup.", expected: loaded, ip: IP }),
    );
    expect(stale).toEqual({ code: "CONFLICT", fields: [], message: PROFILE_CHANGED_MESSAGE });
    expect(await shopRow(t.shopId)).toMatchObject({
      name: "Bean & Leaf Two",
      description: "Fresh bread daily.",
      updatedAt: before.updatedAt,
    });
    // Tab A's next save, based on its own last answer, goes through.
    const a2 = await saveProfile(t.owner, {
      ...a1.profile,
      description: "Now with soup.",
      expected: a1.profile,
      ip: IP,
    });
    expect(a2.profile).toMatchObject({ name: "Bean & Leaf Two", description: "Now with soup." });
    // Another card's save in between (business details, hours…) doesn't make the profile stale.
    await saveNotificationPrefs(t.owner, {
      notifyRequests: false,
      notifyOwnerApprovals: true,
      notifyFeedback: true,
      weeklyEmail: true,
      ip: IP,
    });
    await saveProfile(t.owner, { ...a2.profile, phone: "", expected: a2.profile, ip: IP });
    expect((await shopRow(t.shopId)).phone).toBeNull();
  });

  it.each([
    ["phone", { phone: "+1 202 555 0100" }],
    ["category", { category: "casino" }],
    ["name", { name: " " }],
  ])("an invalid %s saves nothing and names the field", async (field, patch) => {
    const t = await team();
    const before = await shopRow(t.shopId);
    const f = await failure(() => saveProfile(t.owner, { ...profile, ...patch, ip: IP }));
    expect(f).toMatchObject({ code: "VALIDATION", fields: [field] });
    expect(await shopRow(t.shopId)).toMatchObject({
      name: before.name,
      category: before.category,
      phone: before.phone,
    });
  });

  it("[P5-14] a premium-rate phone is refused in its own words and saves nothing; one saved earlier stays until an edit", async () => {
    const t = await team();
    const stored = { ...profile, phone: "+449098790000" };
    await db()
      .update(shops)
      .set({ phone: stored.phone })
      .where(eq(shops.id, t.shopId as never));
    const before = await shopRow(t.shopId);
    for (const phone of ["0909 879 0000", "+44 70 1234 5678", stored.phone]) {
      const f = await failure(() => saveProfile(t.owner, { ...stored, phone, ip: IP }));
      expect(f, phone).toEqual({
        code: "VALIDATION",
        fields: ["phone"],
        message: PREMIUM_PHONE_MESSAGE,
      });
    }
    expect(await shopRow(t.shopId)).toEqual(before);
    await saveProfile(t.owner, { ...stored, phone: "0871 200 0000", ip: IP });
    expect((await shopRow(t.shopId)).phone).toBe("+448712000000");
  });

  it("Place ID and VAT: valid ones are stored (VAT compact), an invalid one saves neither", async () => {
    const t = await team();
    await saveBusinessDetails(t.owner, {
      googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
      vatNumber: "gb 980 7806 84",
      ip: IP,
    });
    expect(await shopRow(t.shopId)).toMatchObject({
      googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
      vatNumber: "GB980780684",
    });
    const f = await failure(() =>
      saveBusinessDetails(t.owner, { googlePlaceId: "", vatNumber: "GB123456789", ip: IP }),
    );
    expect(f).toMatchObject({
      code: "VALIDATION",
      fields: ["vatNumber"],
      message: SETTINGS_MESSAGES.vat,
    });
    const bad = await failure(() =>
      saveBusinessDetails(t.owner, { googlePlaceId: "not a place id!", vatNumber: "", ip: IP }),
    );
    expect(bad).toMatchObject({ code: "VALIDATION", fields: ["googlePlaceId"] });
    expect(await shopRow(t.shopId)).toMatchObject({
      googlePlaceId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
      vatNumber: "GB980780684",
    });
    // Empty clears both.
    await saveBusinessDetails(t.owner, { googlePlaceId: " ", vatNumber: "", ip: IP });
    expect(await shopRow(t.shopId)).toMatchObject({ googlePlaceId: null, vatNumber: null });
  });

  it("quick picks: saved trimmed; nine are refused and the eight stay", async () => {
    const t = await team();
    const eight = Array.from({ length: 8 }, (_, i) => ({
      label: ` Item ${String(i)} `,
      pricePence: 100 + i,
    }));
    const saved = await saveQuickPicks(t.owner, { picks: eight, ip: IP });
    expect(saved.picks[0]).toEqual({ label: "Item 0", pricePence: 100 });
    const nine = [...eight, { label: "One more", pricePence: null }];
    expect((await failure(() => saveQuickPicks(t.owner, { picks: nine, ip: IP }))).code).toBe(
      "VALIDATION",
    );
    expect((await shopRow(t.shopId)).quickPicks).toHaveLength(8);
  });

  it("[P2-05] social links (fix-qa-1212): canonical links saved and audited, the landing shows them; a bad one saves none", async () => {
    const t = await team();
    await primeLandingCache(t.shopCode);
    const saved = await saveSocialLinks(t.owner, {
      links: { instagram: " @bean.leaf ", whatsapp: "07700 900123", website: "", x: "" },
      ip: IP,
    });
    expect(saved.links).toEqual({
      instagram: "https://www.instagram.com/bean.leaf",
      whatsapp: "https://wa.me/447700900123",
    });
    expect(await landingCached(t.shopCode)).toBe(false);
    expect((await lastAudit(t.shopId, "shop.settings.social"))?.meta).toMatchObject({
      networks: ["instagram", "whatsapp"],
    });
    const landing = await readShopLanding(t.shopCode as ShopCode, londonDate(new Date()));
    expect(landing.kind === "live" && landing.shop.socialLinks).toEqual(saved.links);

    const f = await failure(() =>
      saveSocialLinks(t.owner, {
        links: { instagram: "@bean.leaf", facebook: "https://evil.example/page" },
        ip: IP,
      }),
    );
    expect(f).toMatchObject({ code: "VALIDATION", fields: ["facebook"] });
    // Nothing written: the earlier links stand, and a value smuggled into the row is never shown.
    await db().execute(
      sql`UPDATE shops SET social_links = '{"instagram":"https://evil.example/x","x":"https://x.com/ok"}'::jsonb WHERE id = ${t.shopId}`,
    );
    const tampered = await readShopLanding(t.shopCode as ShopCode, londonDate(new Date()));
    expect(tampered.kind === "live" && tampered.shop.socialLinks).toEqual({
      x: "https://x.com/ok",
    });
  });

  it("[P5-14] social links: only the fields sent change, so one an admin took off meanwhile stays off", async () => {
    const t = await team();
    const website = "https://not-the-cafe.example/";
    await saveSocialLinks(t.owner, { links: { instagram: "@bean.leaf", website }, ip: IP });
    await db().execute(
      sql`UPDATE shops SET social_links = social_links - 'website' WHERE id = ${t.shopId}`,
    );
    // The Settings tab was open all along: it sends what the owner changed there.
    const saved = await saveSocialLinks(t.owner, { links: { x: "@beanleaf" }, ip: IP });
    const links = { instagram: "https://www.instagram.com/bean.leaf", x: "https://x.com/beanleaf" };
    expect(saved.links).toEqual(links);
    expect((await shopRow(t.shopId)).socialLinks).toEqual(links);
    await saveSocialLinks(t.owner, { links: { instagram: "" }, ip: IP });
    expect((await shopRow(t.shopId)).socialLinks).toEqual({ x: links.x });
  });

  it("notification preferences and the weekly email toggle are saved and audited", async () => {
    const t = await team();
    const prefs = {
      notifyRequests: false,
      notifyOwnerApprovals: true,
      notifyFeedback: false,
      weeklyEmail: false,
    };
    await saveNotificationPrefs(t.owner, { ...prefs, ip: IP });
    expect(await shopRow(t.shopId)).toMatchObject(prefs);
    expect((await lastAudit(t.shopId, "shop.settings.notifications"))?.meta).toEqual({
      requests: false,
      ownerApprovals: true,
      feedback: false,
      weeklySummary: false,
    });
  });
});

describe("[P3-12] settings: a notifications save writes only the switches it changed (P3-D close QA Q1)", () => {
  it("a Settings tab opened before a one-click unsubscribe can't turn the weekly email back on", async () => {
    const t = await team();
    // The tab loaded with every switch on; then the owner unsubscribed from the mail.
    await db()
      .update(shops)
      .set({ weeklyEmail: false })
      .where(eq(shops.id, t.shopId as never));
    await saveNotificationPrefs(t.owner, { notifyFeedback: false, ip: IP });
    const [row] = await db()
      .select({
        weekly: shops.weeklyEmail,
        feedback: shops.notifyFeedback,
        requests: shops.notifyRequests,
      })
      .from(shops)
      .where(eq(shops.id, t.shopId as never));
    expect(row).toEqual({ weekly: false, feedback: false, requests: true });
  });

  it("a save that changes nothing is refused (nothing written, nothing audited)", async () => {
    const t = await team();
    expect((await failure(() => saveNotificationPrefs(t.owner, { ip: IP }))).code).toBe(
      "VALIDATION",
    );
  });
});

describe("[P2-05] settings: location (postcodes.io with a manual pin)", () => {
  const address = { addressLine1: " 12  Camden High St ", addressLine2: "", town: "London" };

  it("a found postcode without a pin puts the shop at its centre; a pin nearby is kept", async () => {
    const t = await team();
    await primeLandingCache(t.shopCode);
    const r = await saveLocation(t.owner, { ...address, postcode: "nw17jr", pin: null, ip: IP });
    expect(r.location).toEqual(NW1);
    const row = await shopRow(t.shopId);
    expect(row).toMatchObject({
      addressLine1: "12 Camden High St",
      addressLine2: null,
      postcode: "NW1 7JR",
    });
    expect(row.location?.lat).toBeCloseTo(NW1.lat, 6);
    expect(await landingCached(t.shopCode)).toBe(false);
    const near = { lat: 51.542, lng: -0.145 };
    await saveLocation(t.owner, { ...address, postcode: "NW1 7JR", pin: near, ip: IP });
    expect((await shopRow(t.shopId)).location?.lng).toBeCloseTo(near.lng, 6);
  });

  it("a pin more than 2 km from the postcode, or outside the UK, is refused and nothing changes", async () => {
    const t = await team();
    await saveLocation(t.owner, { ...address, postcode: "NW1 7JR", pin: null, ip: IP });
    const far = await failure(() =>
      saveLocation(t.owner, {
        ...address,
        postcode: "NW1 7JR",
        pin: { lat: 51.5713, lng: -0.1466 },
        ip: IP,
      }),
    );
    expect(far).toMatchObject({
      code: "VALIDATION",
      fields: ["pin"],
      message: SETTINGS_MESSAGES.pinTooFar,
    });
    const paris = await failure(() =>
      saveLocation(t.owner, {
        ...address,
        postcode: POSTCODE_UNAVAILABLE_FIXTURE,
        pin: { lat: 48.8566, lng: 2.3522 },
        ip: IP,
      }),
    );
    expect(paris).toMatchObject({
      code: "VALIDATION",
      fields: ["pin"],
      message: SETTINGS_MESSAGES.pinOutsideUk,
    });
    expect((await shopRow(t.shopId)).location?.lat).toBeCloseTo(NW1.lat, 6);
  });

  it("postcodes.io down: the owner's pin is saved; without a pin it asks for one", async () => {
    const t = await team();
    const noPin = await failure(() =>
      saveLocation(t.owner, {
        ...address,
        postcode: POSTCODE_UNAVAILABLE_FIXTURE,
        pin: null,
        ip: IP,
      }),
    );
    expect(noPin).toMatchObject({
      code: "VALIDATION",
      fields: ["pin"],
      message: SETTINGS_MESSAGES.postcodeDown,
    });
    const pin = { lat: 57.1497, lng: -2.0943 };
    await saveLocation(t.owner, {
      ...address,
      postcode: POSTCODE_UNAVAILABLE_FIXTURE,
      pin,
      ip: IP,
    });
    expect(await shopRow(t.shopId)).toMatchObject({ postcode: POSTCODE_UNAVAILABLE_FIXTURE });
    expect((await lastAudit(t.shopId, "shop.settings.location"))?.meta).toMatchObject({
      lookup: "unavailable",
      pinMoved: true,
    });
  });

  it("an unknown or malformed postcode, or no first line, is refused", async () => {
    const t = await team();
    expect(
      await failure(() =>
        saveLocation(t.owner, { ...address, postcode: "SW1A 9ZZ", pin: null, ip: IP }),
      ),
    ).toMatchObject({
      code: "VALIDATION",
      fields: ["postcode"],
      message: SETTINGS_MESSAGES.postcodeNotFound,
    });
    expect(
      await failure(() =>
        saveLocation(t.owner, { ...address, postcode: "nonsense", pin: null, ip: IP }),
      ),
    ).toMatchObject({ code: "VALIDATION", fields: ["postcode"] });
    expect(
      await failure(() =>
        saveLocation(t.owner, {
          ...address,
          addressLine1: "  ",
          postcode: "NW1 7JR",
          pin: null,
          ip: IP,
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", fields: ["addressLine1"] });
    expect((await shopRow(t.shopId)).postcode).toBeNull();
  });
});

describe("[P2-05] settings: hours and closures", () => {
  const hoursOf = async (shopId: string) =>
    (
      await db()
        .select({ weekday: shopHours.weekday, opens: shopHours.opens, closes: shopHours.closes })
        .from(shopHours)
        .where(eq(shopHours.shopId, shopId))
    )
      .map((h) => `${String(h.weekday)} ${h.opens.slice(0, 5)}-${h.closes.slice(0, 5)}`)
      .sort();

  it("saves a week with an overnight window and a closed day, replacing the old hours", async () => {
    const t = await team();
    await makeShopHours(t.shopId, [{ weekday: 3, opens: "08:00", closes: "12:00" }]);
    await primeLandingCache(t.shopCode);
    await saveHours(t.owner, {
      rows: [
        { weekday: 5, opens: "18:00", closes: "02:00" },
        { weekday: 6, opens: "10:00", closes: "16:00" },
        { weekday: 7, opens: "20:00", closes: "24:00" },
      ],
      ip: IP,
    });
    expect(await hoursOf(t.shopId)).toEqual(["5 18:00-02:00", "6 10:00-16:00", "7 20:00-24:00"]);
    expect(await landingCached(t.shopCode)).toBe(false);
    const page = await readSettingsPage(t.owner);
    expect(page.hours).toContainEqual({ weekday: 7, opens: "20:00", closes: "24:00" });
  });

  it("an overlap (Friday night into Saturday) saves nothing and names the day", async () => {
    const t = await team();
    await makeShopHours(t.shopId, [{ weekday: 1, opens: "09:00", closes: "17:00" }]);
    const f = await failure(() =>
      saveHours(t.owner, {
        rows: [
          { weekday: 5, opens: "18:00", closes: "02:00" },
          { weekday: 6, opens: "01:00", closes: "16:00" },
        ],
        ip: IP,
      }),
    );
    expect(f).toMatchObject({ code: "VALIDATION", fields: ["day6"] });
    expect(f.message).toMatch(/^Saturday: /);
    expect(await hoursOf(t.shopId)).toEqual(["1 09:00-17:00"]);
  });

  it("closures: upcoming ones replaced (a DST change day is a plain date), past ones kept, a past date refused", async () => {
    const t = await team();
    await makeShopHours(
      t.shopId,
      [],
      [{ date: "2026-11-20", note: "Refit" }, { date: "2026-12-24" }],
    );
    const now = new Date("2026-12-01T12:00:00Z");
    await saveClosures(
      t.owner,
      {
        rows: [
          { date: "2027-03-28", note: " Clocks change " },
          { date: "2026-12-01", note: null },
        ],
        ip: IP,
      },
      now,
    );
    const rows = await db()
      .select({ date: shopClosures.date, note: shopClosures.note })
      .from(shopClosures)
      .where(eq(shopClosures.shopId, t.shopId));
    expect(rows.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
      { date: "2026-11-20", note: "Refit" },
      { date: "2026-12-01", note: null },
      { date: "2027-03-28", note: "Clocks change" },
    ]);
    const past = await failure(() =>
      saveClosures(t.owner, { rows: [{ date: "2026-11-30", note: null }], ip: IP }, now),
    );
    expect(past).toMatchObject({ code: "VALIDATION", message: SETTINGS_MESSAGES.closurePast });
    const dup = await failure(() =>
      saveClosures(
        t.owner,
        {
          rows: [
            { date: "2026-12-05", note: null },
            { date: "2026-12-05", note: "x" },
          ],
          ip: IP,
        },
        now,
      ),
    );
    expect(dup).toMatchObject({ code: "VALIDATION", message: SETTINGS_MESSAGES.closureDuplicate });
  });
});

describe("[P2-05] settings: gallery order, removing photos", () => {
  /** A processed (ready) shop photo and, for the gallery, its place, as the images job leaves them. */
  async function readyPhoto(
    shopId: string,
    purpose: "gallery" | "logo",
    position?: number,
  ): Promise<{ uploadId: string; galleryId: string | null }> {
    const uploadId = newId();
    await db()
      .insert(uploads)
      .values({
        id: uploadId,
        shopId,
        purpose,
        contentType: "image/jpeg",
        size: 1000,
        status: "ready",
        expiresAt: new Date(Date.now() + 60_000),
        etag: '"etag"',
        submittedAt: new Date(),
        processedAt: new Date(),
        attachedAt: new Date(),
        variants: [
          {
            format: "webp",
            width: 800,
            height: 600,
            key: `public/shops/${shopId}/${uploadId}/800.webp`,
          },
        ],
      });
    if (position === undefined) return { uploadId, galleryId: null };
    const galleryId = newId();
    await db().insert(shopGallery).values({ id: galleryId, shopId, uploadId, position });
    return { uploadId, galleryId };
  }
  const released = async (id: string) =>
    (await db().select({ at: uploads.releasedAt }).from(uploads).where(eq(uploads.id, id)))[0]
      ?.at ?? null;

  it("reorders the gallery (positions swap) and refuses an order that isn't the current set", async () => {
    const t = await team();
    const a = await readyPhoto(t.shopId, "gallery", 0);
    const b = await readyPhoto(t.shopId, "gallery", 1);
    const c = await readyPhoto(t.shopId, "gallery", 2);
    const ids = [c.galleryId, a.galleryId, b.galleryId] as string[];
    await reorderGalleryPhotos(t.owner, { ids, ip: IP });
    expect((await readSettingsPage(t.owner)).gallery.map((g) => g.id)).toEqual(ids);
    for (const wrong of [
      [a.galleryId, b.galleryId],
      [a.galleryId, a.galleryId, b.galleryId],
      [a.galleryId, b.galleryId, newId()],
    ])
      expect(
        (await failure(() => reorderGalleryPhotos(t.owner, { ids: wrong as string[], ip: IP })))
          .code,
      ).toBe("CONFLICT");
    expect((await readSettingsPage(t.owner)).gallery.map((g) => g.id)).toEqual(ids);
  });

  it("removing a gallery photo deletes its place and releases the upload; another shop's photo is NOT_FOUND", async () => {
    const t = await team();
    const other = await team();
    const mine = await readyPhoto(t.shopId, "gallery", 0);
    const theirs = await readyPhoto(other.shopId, "gallery", 0);
    expect(
      (
        await failure(() =>
          removeGalleryPhoto(t.owner, { galleryId: theirs.galleryId as string, ip: IP }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(await released(theirs.uploadId)).toBeNull();
    await removeGalleryPhoto(t.owner, { galleryId: mine.galleryId as string, ip: IP });
    expect((await readSettingsPage(t.owner)).gallery).toEqual([]);
    expect(await released(mine.uploadId)).not.toBeNull();
  });

  it("removing the logo clears it and releases its upload; the landing cache is dropped", async () => {
    const t = await team();
    const logo = await readyPhoto(t.shopId, "logo");
    await db()
      .update(shops)
      .set({ logoUploadId: logo.uploadId, logoUrl: "https://cdn.example/logo.webp" })
      .where(eq(shops.id, t.shopId as never));
    await primeLandingCache(t.shopCode);
    await removeShopPhoto(t.owner, { which: "logo", ip: IP });
    expect(await shopRow(t.shopId)).toMatchObject({ logoUrl: null, logoUploadId: null });
    expect(await released(logo.uploadId)).not.toBeNull();
    expect(await landingCached(t.shopCode)).toBe(false);
    // A cover with no upload behind it (demo photo) is cleared too.
    await db()
      .update(shops)
      .set({ coverUrl: "/demo/shops/cafe.webp" })
      .where(eq(shops.id, t.shopId as never));
    await removeShopPhoto(t.owner, { which: "cover", ip: IP });
    expect((await shopRow(t.shopId)).coverUrl).toBeNull();
  });
});
