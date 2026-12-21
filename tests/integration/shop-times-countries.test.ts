import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { initialDraft, toOfferFields } from "@/features/offers/editor-model";
import { createOfferInput } from "@/features/offers/input";
import { offerWhen } from "@/features/offers/when";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { offers, pointRequests, receipts } from "@/server/db/schema";
import { transaction } from "@/server/repos/_base";
import { readOwnMemberShop } from "@/server/repos/memberships";
import { approveRequest } from "@/server/services/approvals";
import {
  createOffer,
  loadOfferEditor,
  loadOffersPage,
  publishOffer,
} from "@/server/services/offers";
import { loadShopOffers } from "@/server/services/offers-feed";
import {
  makeMembership,
  makeOffer,
  makeOfferBanner,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** DI-03 step B: the other visible times, on the shop's own clock, with the country read from the shop's row. */
const IP = "203.0.113.9";

async function shopIn(country: CountryCode): Promise<{ id: string; owner: ShopScope }> {
  const shop = await makeShop({ country, name: `Demo ${country}` });
  const u = await makeUser();
  await makeStaff(shop.id, u.id, "owner");
  return { id: shop.id, owner: mintShopScope({ userId: u.id, shopId: shop.id, role: "owner" }) };
}

/** The UTC date `n` days on. */
const dayOn = (n: number): string =>
  new Date(Date.now() + n * 24 * 3_600_000).toISOString().slice(0, 10);

const create = (
  owner: ShopScope,
  over: Partial<Parameters<typeof createOffer>[1]> &
    Pick<Parameters<typeof createOffer>[1], "kind">,
) =>
  transaction(owner, (tx) =>
    createOffer(
      owner,
      {
        title: "Free chai",
        description: "With any snack.",
        terms: null,
        bannerUploadId: null,
        startsAt: "now",
        endsAt: null,
        audience: "all",
        audienceSegment: null,
        ageRestricted: false,
        claimsPerCustomer: 1,
        stockLimit: null,
        notify: false,
        publish: true,
        ip: IP,
        ...over,
      },
      tx,
    ),
  );

describe("[DI-03] offers on the shop's own clock", () => {
  it("an Indian shop's 10:00 start and 23:59 end are stored as 04:30 and 18:29 UTC and read back as typed", async () => {
    const { id, owner } = await shopIn("IN");
    const editor = await loadOfferEditor(owner, null);
    expect(editor.country).toBe("IN");
    const start = dayOn(2);
    const end = dayOn(6);
    const draft = {
      ...initialDraft(null, new Date(), { country: editor.country }),
      title: "Free chai",
      description: "With any snack.",
      startNow: false,
      startDate: start,
      startTime: "10:00",
      endDate: end,
      endTime: "23:59",
    };
    const typed = toOfferFields(draft, await makeOfferBanner(id), editor.country);
    if (!typed.ok || !typed.fields.endsAt) throw new Error("the form refused the offer");
    const { offerId } = await create(owner, {
      kind: "shop",
      bannerUploadId: typed.fields.bannerUploadId,
      startsAt: new Date(typed.fields.startsAt),
      endsAt: new Date(typed.fields.endsAt),
    });
    const [row] = await db().select().from(offers).where(eq(offers.id, offerId));
    expect(row?.startsAt?.toISOString()).toBe(`${start}T04:30:00.000Z`);
    expect(row?.endsAt?.toISOString()).toBe(`${end}T18:29:00.000Z`);
    const page = await loadOffersPage(owner);
    expect(page.country).toBe("IN");
    const shown = page.offers.find((o) => o.id === offerId);
    if (!shown) throw new Error("the offer isn't listed");
    expect(offerWhen(shown, page.country)).toMatch(/^Starts .*, 10:00, ends .*, 23:59$/);
  });

  it("a second Daily Drop at a Saudi shop is refused with its own hour; a UK shop's words stay", async () => {
    const said = async (country: CountryCode): Promise<string> => {
      const { id, owner } = await shopIn(country);
      await create(owner, { kind: "daily_drop", bannerUploadId: await makeOfferBanner(id) });
      const second = await create(owner, {
        kind: "daily_drop",
        publish: false,
        bannerUploadId: await makeOfferBanner(id),
      });
      try {
        await transaction(owner, (tx) =>
          publishOffer(owner, { offerId: second.offerId, ip: IP }, tx),
        );
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      return "published";
    };
    expect(await said("SA")).toMatch(/can go up after 0[23]:00\.$/); // UK midnight in Riyadh: 03:00, 02:00 in BST
    expect(await said("GB")).toMatch(/can go up after midnight\.$/);
  });

  it("customers get the shop's country with its offer cards; a UK card carries none", async () => {
    const c = await makeUser();
    const me = mintCustomerScope({ userId: c.id });
    for (const country of ["PK", "GB"] as const) {
      const { id } = await shopIn(country);
      await makeMembership(c.id, id);
      await makeOffer(id);
      const [card] = await loadShopOffers(me, id);
      expect(card?.country).toBe(country === "GB" ? undefined : country);
      expect((await readOwnMemberShop(me, id))?.country).toBe(country);
    }
  });

  it("the offer input takes no country: whose clock it is comes from the shop's row", () => {
    const base = {
      shopId: "0190f0c0-0000-7000-8000-000000000001",
      kind: "shop",
      publish: false,
      title: "Free chai",
      description: "With any snack.",
      terms: "",
      bannerUploadId: null,
      startsAt: "now",
      endsAt: `${dayOn(6)}T18:29:00.000Z`,
      audience: "all",
      audienceSegment: null,
      ageRestricted: false,
      claimsPerCustomer: 1,
      stockLimit: null,
      notify: false,
    };
    expect(createOfferInput.safeParse(base).success).toBe(true);
    expect(createOfferInput.safeParse({ ...base, country: "SA" }).success).toBe(false);
  });
});

describe("[DI-03] receipts carry the shop's country", () => {
  it.each(["SA", "GB"] as const)("an approval at a %s shop", async (country) => {
    const { id, owner } = await shopIn(country);
    await makeProgramme(id, 1_000);
    const c = await makeUser();
    const m = await makeMembership(c.id, id);
    const requestId = newId();
    await db()
      .insert(pointRequests)
      .values({
        id: requestId,
        membershipId: m.id,
        userId: c.id,
        shopId: id,
        idempotencyKey: newId(),
        requestedAt: new Date(Date.now() - 60_000),
      });
    const res = await transaction(owner, (tx) => approveRequest(owner, { requestId }, tx));
    if (res.outcome !== "approved") throw new Error("not approved");
    const [row] = await db().select().from(receipts).where(eq(receipts.id, res.receiptId));
    if (country === "GB") {
      expect(row?.data).not.toHaveProperty("country");
      expect(res.receipt).not.toHaveProperty("country");
    } else {
      expect(row?.data.country).toBe("SA");
      expect(res.receipt.country).toBe("SA");
    }
  });
});
