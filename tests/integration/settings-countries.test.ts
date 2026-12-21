import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { locationInput, profileInput } from "@/features/settings/input";
import type { ShopId } from "@/lib/brand";
import { PIN_REQUIRED } from "@/lib/registration";
import { mintShopScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { shops } from "@/server/db/schema";
import { type AppError, isAppError } from "@/server/errors";
import { saveLocation, saveProfile } from "@/server/services/shop-settings";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";

/**
 * [DI-01] Shop settings for a shop outside the UK (security design check M3): the location and the profile phone
 * follow the shop's own country, read from its row; the settings inputs take no country from the client.
 */
const IP = "local";
const RIYADH = { lat: 24.7136, lng: 46.6753 };

async function saudiOwner(): Promise<{ shopId: ShopId; owner: ShopScope }> {
  const [shop, owner] = await Promise.all([makeShop({ status: "active" }), makeUser()]);
  await makeStaff(shop.id, owner.id, "owner");
  await db().update(shops).set({ country: "SA" }).where(eq(shops.id, shop.id));
  return {
    shopId: shop.id,
    owner: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
  };
}

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

const fieldMessage = (err: AppError, field: string): string | undefined =>
  err.fieldErrors?.[field]?.[0];

const address = { addressLine1: "King Fahd Road", addressLine2: "", town: "Riyadh" };

describe("[DI-01] settings for a shop outside the UK", () => {
  let t: { shopId: ShopId; owner: ShopScope };
  beforeEach(async () => {
    t = await saudiOwner();
  });

  it("saves a location with no postal code and a pin in the country, without a postcode lookup", async () => {
    const r = await saveLocation(t.owner, { ...address, postcode: "", pin: RIYADH, ip: IP });
    expect(r.location).toEqual(RIYADH);
    const [row] = await db()
      .select({ postcode: shops.postcode, town: shops.town, country: shops.country })
      .from(shops)
      .where(eq(shops.id, t.shopId));
    expect(row).toEqual({ postcode: null, town: "Riyadh", country: "SA" });
    await saveLocation(t.owner, { ...address, postcode: " 12271 ", pin: RIYADH, ip: IP });
    const [again] = await db()
      .select({ postcode: shops.postcode })
      .from(shops)
      .where(eq(shops.id, t.shopId));
    expect(again?.postcode).toBe("12271");
  });

  it("asks for the pin, refuses one outside the country and a postal code in the wrong shape", async () => {
    const noPin = await refusal(() =>
      saveLocation(t.owner, { ...address, postcode: "", pin: null, ip: IP }),
    );
    expect(fieldMessage(noPin, "pin")).toBe(PIN_REQUIRED);
    const london = await refusal(() =>
      saveLocation(t.owner, { ...address, postcode: "", pin: { lat: 51.5, lng: -0.12 }, ip: IP }),
    );
    expect(fieldMessage(london, "pin")).toBe("The pin isn't in Saudi Arabia.");
    const ukPostcode = await refusal(() =>
      saveLocation(t.owner, { ...address, postcode: "NW1 7JR", pin: RIYADH, ip: IP }),
    );
    expect(fieldMessage(ukPostcode, "postcode")).toMatch(/5-digit postal code/);
  });

  it("takes the profile phone in the shop's country, not a UK one", async () => {
    const profile = { name: "Riyadh Roasters", tradingName: "", category: "cafe", description: "" };
    await saveProfile(t.owner, { ...profile, phone: "011 234 5678", ip: IP });
    const [row] = await db()
      .select({ phone: shops.phone })
      .from(shops)
      .where(eq(shops.id, t.shopId));
    expect(row?.phone).toBe("+966112345678");
    const uk = await refusal(() =>
      saveProfile(t.owner, { ...profile, phone: "07911 123456", ip: IP }),
    );
    expect(fieldMessage(uk, "phone")).toMatch(/Saudi Arabia phone number/);
  });

  it("the settings inputs take no country from the client", () => {
    const shopId = t.shopId;
    expect(
      locationInput.safeParse({ shopId, ...address, postcode: "", pin: RIYADH, country: "GB" })
        .success,
    ).toBe(false);
    expect(
      profileInput.safeParse({
        shopId,
        name: "x",
        tradingName: "",
        category: "cafe",
        description: "",
        phone: "",
        country: "GB",
      }).success,
    ).toBe(false);
  });
});
