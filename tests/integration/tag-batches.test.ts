import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { isTagPublicId } from "@/lib/nfc-tag";
import { mintShopScope, publicScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { nfcTags } from "@/server/db/schema";
import { readShopTags, resolveTagShopCode } from "@/server/repos/nfc-tags";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { makeNfcTag } from "@/server/testing/kit";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P2-14 admin QR & NFC batches (docs/phases/P2-14-plan.md) against the real database and roles: tag IDs and the
 * public tag URL resolver (step A).
 */

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

const VISITOR = publicScope("test: a visitor opens an NFC tag URL");

describe("[P2-14] tag IDs and the tag URL", () => {
  it("every tag gets its own well-formed public ID (the column default for rows made in SQL)", async () => {
    const shop = await makeShop();
    const a = await makeNfcTag(shop.id);
    const b = await makeNfcTag(shop.id);
    expect(isTagPublicId(a.publicId)).toBe(true);
    expect(isTagPublicId(b.publicId)).toBe(true);
    expect(a.publicId).not.toBe(b.publicId);
  });

  it("public IDs are unique and must be 20 lower-case hex characters", async () => {
    const shop = await makeShop();
    const a = await makeNfcTag(shop.id);
    expect(
      await pgCode(() => db().insert(nfcTags).values({ shopId: shop.id, publicId: a.publicId })),
    ).toBe("23505");
    expect(
      await pgCode(() =>
        db().insert(nfcTags).values({ shopId: shop.id, publicId: "0123456789ABCDEF0123" }),
      ),
    ).toBe("23514");
  });

  it("resolves a tag ID to its shop's code; unknown, malformed and not-yet-activated shops resolve to nothing", async () => {
    const shop = await makeShop();
    const tag = await makeNfcTag(shop.id);
    expect(await resolveTagShopCode(VISITOR, tag.publicId)).toBe(shop.shopCode);
    expect(await resolveTagShopCode(VISITOR, "0".repeat(20))).toBeNull();
    expect(await resolveTagShopCode(VISITOR, "not-a-tag-id' OR 1=1 --")).toBeNull();
    const pending = await makeShop({ status: "pending" });
    const early = await makeNfcTag(pending.id);
    expect(await resolveTagShopCode(VISITOR, early.publicId)).toBeNull();
  });

  it("suspended and closed shops still resolve (their landing page shows the notice)", async () => {
    for (const status of ["suspended", "closed"] as const) {
      const shop = await makeShop({ status });
      const tag = await makeNfcTag(shop.id);
      expect(await resolveTagShopCode(VISITOR, tag.publicId)).toBe(shop.shopCode);
    }
  });

  it("a replaced tag, and one replaced twice over, still lands on the same shop", async () => {
    const shop = await makeShop();
    const first = await makeNfcTag(shop.id);
    const second = await makeNfcTag(shop.id);
    const third = await makeNfcTag(shop.id);
    await db().transaction(async (tx) => {
      await tx
        .update(nfcTags)
        .set({ status: "replaced", replacedBy: second.id })
        .where(eq(nfcTags.id, first.id));
    });
    await db().transaction(async (tx) => {
      await tx
        .update(nfcTags)
        .set({ replacedBy: third.id })
        .where(eq(nfcTags.replacedBy, second.id));
      await tx
        .update(nfcTags)
        .set({ status: "replaced", replacedBy: third.id })
        .where(eq(nfcTags.id, second.id));
    });
    for (const t of [first, second, third])
      expect(await resolveTagShopCode(VISITOR, t.publicId)).toBe(shop.shopCode);
  });

  it("a tag's shop, public ID and batch never change (nfc_tags_fixed)", async () => {
    const [a, b] = [await makeShop(), await makeShop()];
    const tag = await makeNfcTag(a.id);
    expect(
      await pgCode(() => db().update(nfcTags).set({ shopId: b.id }).where(eq(nfcTags.id, tag.id))),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        db()
          .update(nfcTags)
          .set({ publicId: "f".repeat(20) })
          .where(eq(nfcTags.id, tag.id)),
      ),
    ).toBe("42501");
  });

  it("the shop's kit lists only tags in service: spares (generated/shipped) and replaced tags are left out", async () => {
    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const live = await makeNfcTag(shop.id);
    const spare = await makeNfcTag(shop.id);
    const posted = await makeNfcTag(shop.id);
    await db().update(nfcTags).set({ status: "generated" }).where(eq(nfcTags.id, spare.id));
    await db().update(nfcTags).set({ status: "shipped" }).where(eq(nfcTags.id, posted.id));
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const tags = await readShopTags(scope);
    expect(tags.map((t) => t.id)).toEqual([live.id]);
    expect(tags[0]?.publicId).toBe(live.publicId);
  });
});
