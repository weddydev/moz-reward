import { eq } from "drizzle-orm";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import * as cardRoute from "@/app/api/me/share-cards/[kind]/[subject]/route";
import { newId } from "@/lib/id";
import { CARD_SIZES } from "@/lib/share-cards";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { monthlyRecaps, rewards, shops } from "@/server/db/schema";
import { readOwnLatestRecap } from "@/server/repos/recaps";
import { SHARE_CARD_LIMITS, shareCardRenders } from "@/server/services/share-card-route";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-12 step C: share-card URLs against real rows, signed in as real principals (PRODUCT §11, SECURITY §3, §7).
 * Own → 200 PNG; another customer's, a shop team's or an admin's request for someone else's → the same 404; signed
 * out → 401; ETag/304 from the content hash.
 */

type Principal = Awaited<ReturnType<typeof loadPrincipal>>;

const as = (userId: string): Promise<Principal> =>
  loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });

async function customer(): Promise<string> {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  return u.id;
}

async function reward(
  membershipId: string,
  shopId: string,
  kind: "main" | "milestone",
  ingotNumber: number,
  label = "Free coffee & cake",
): Promise<string> {
  const id = newId();
  await db()
    .insert(rewards)
    .values({
      id,
      membershipId,
      shopId,
      kind,
      label,
      ingotNumber,
      milestonePercent: kind === "milestone" ? 50 : null,
      rewardsVersion: 1,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    });
  return id;
}

async function recap(userId: string, month: string, visits: number, shopName: string) {
  await db()
    .insert(monthlyRecaps)
    .values({ userId, month, visits, gold: visits * 80, ingots: 1, favouriteShopName: shopName });
}

async function world() {
  const [shop, otherShop, ownerUser, adminUser] = await Promise.all([
    makeShop({ name: "Brew Ltd", tradingName: "Brew & Bloom Café" }),
    makeShop({ name: "Elsewhere" }),
    makeUser(),
    makeUser(),
  ]);
  const [me, stranger] = await Promise.all([customer(), customer()]);
  await Promise.all([makeStaff(shop.id, ownerUser.id, "owner"), makeAdmin(adminUser.id, "owner")]);
  const mine = await makeMembership(me, shop.id);
  const theirs = await makeMembership(stranger, otherShop.id);
  const main = await reward(mine.id, shop.id, "main", 3);
  const milestone = await reward(mine.id, shop.id, "milestone", 4, "Free cookie");
  const strangersReward = await reward(theirs.id, otherShop.id, "main", 1);
  await recap(me, "2026-11", 5, "Brew & Bloom Café");
  return {
    shop,
    me,
    stranger,
    main,
    milestone,
    strangersReward,
    meP: await as(me),
    strangerP: await as(stranger),
    ownerP: await as(ownerUser.id),
    adminP: await as(adminUser.id),
  };
}

function get(
  who: Principal | null,
  kind: string,
  subject: string,
  query = "",
  headers: Record<string, string> = {},
): Promise<Response> {
  return runAsPrincipal(who, () =>
    cardRoute.GET(
      new Request(`http://localhost:3100/api/me/share-cards/${kind}/${subject}${query}`, {
        headers,
      }),
      { params: Promise.resolve({ kind, subject }) },
    ),
  );
}

async function pngSize(res: Response): Promise<{ width: number; height: number }> {
  const png = new Uint8Array(await res.arrayBuffer());
  expect([...png.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

const errorOf = async (res: Response): Promise<{ status: number; body: unknown }> => ({
  status: res.status,
  body: await res.json(),
});

// KI-224 / KI-114: libvips' loader block list is process-wide. A runner that shares one process across test files
// (Stryker's vitest runner, threads) may already have loaded the upload pipeline (`images/process.ts`, JPEG/PNG/WebP
// only), and `next/og` rasterises the card's SVG with sharp. Unblock the SVG buffer loader, as the web process has it.
beforeAll(() => {
  sharp.unblock({ operation: ["VipsForeignLoadSvgBuffer"] });
});

describe("[P3-12] share cards: own cards", () => {
  it("[P3-12] the customer's reward card is a private, revalidated PNG at the asked size", async () => {
    const w = await world();
    const res = await get(w.meP, "reward", w.main, "?size=story");
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, no-cache",
      "content-disposition": 'inline; filename="moz-rewards-reward-story.png"',
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    });
    expect(res.headers.get("etag")).toMatch(/^"[0-9a-f]{32}"$/);
    expect(await pngSize(res)).toEqual(CARD_SIZES.story);
  }, 20_000);

  it("[P3-12] no size → portrait; ingot card for a main reward; recap card for an own month", async () => {
    const w = await world();
    const ingot = await get(w.meP, "ingot", w.main);
    expect(ingot.status).toBe(200);
    expect(await pngSize(ingot)).toEqual(CARD_SIZES.portrait);
    const recapRes = await get(w.meP, "recap", "2026-11", "?size=portrait");
    expect(recapRes.status).toBe(200);
    expect(await pngSize(recapRes)).toEqual(CARD_SIZES.portrait);
    // A milestone reward is a reward card, never an ingot card (no ingot was filled).
    expect((await get(w.meP, "reward", w.milestone)).status).toBe(200);
    expect((await get(w.meP, "ingot", w.milestone)).status).toBe(404);
  }, 20_000);

  it("[P3-12] same inputs → same ETag and a 304 without a body; changed inputs → a new ETag", async () => {
    const w = await world();
    const first = await get(w.meP, "reward", w.main);
    const etag = first.headers.get("etag") ?? "";
    await first.body?.cancel();
    const again = await get(w.meP, "reward", w.main);
    expect(again.headers.get("etag")).toBe(etag);
    await again.body?.cancel();

    const cached = await get(w.meP, "reward", w.main, "", { "If-None-Match": `W/${etag}, "x"` });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    expect(cached.headers.get("etag")).toBe(etag);

    // The other size is another card.
    const story = await get(w.meP, "reward", w.main, "?size=story", { "If-None-Match": etag });
    expect(story.status).toBe(200);
    expect(story.headers.get("etag")).not.toBe(etag);
    await story.body?.cancel();

    // The shop renames itself: the card changes, so the browser's copy no longer matches.
    await db().update(shops).set({ tradingName: "Bloom Café" }).where(eq(shops.id, w.shop.id));
    const renamed = await get(w.meP, "reward", w.main, "", { "If-None-Match": etag });
    expect(renamed.status).toBe(200);
    expect(renamed.headers.get("etag")).not.toBe(etag);
    await renamed.body?.cancel();
  }, 20_000);

  it("[P3-14] every render slot busy → 503 + Retry-After without rendering; a 304 needs no slot (P3-D close L4)", async () => {
    const w = await world();
    const first = await get(w.meP, "reward", w.main);
    const etag = first.headers.get("etag") ?? "";
    await first.body?.cancel();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slots = Array.from({ length: SHARE_CARD_LIMITS.rendersAtOnce }, () =>
      shareCardRenders.run(() => held),
    );
    try {
      const refused = await get(w.meP, "reward", w.main, "?size=story");
      expect(refused.status).toBe(503);
      expect(refused.headers.get("retry-after")).toBe(String(SHARE_CARD_LIMITS.busyRetryAfterSec));
      expect(refused.headers.get("cache-control")).toBe("private, no-store");
      expect(await refused.json()).toMatchObject({ error: { code: "UNAVAILABLE" } });
      const cached = await get(w.meP, "reward", w.main, "", { "If-None-Match": etag });
      expect(cached.status).toBe(304);
    } finally {
      release();
      await Promise.all(slots);
    }
    const after = await get(w.meP, "reward", w.main, "?size=story");
    expect(after.status).toBe(200);
    await after.body?.cancel();
  }, 20_000);
});

describe("[P3-12] share cards: authorisation", () => {
  it("[P3-12] another customer's reward → the same 404 as an id that doesn't exist", async () => {
    const w = await world();
    const unknown = await errorOf(await get(w.strangerP, "reward", newId()));
    expect(unknown.status).toBe(404);
    expect(await errorOf(await get(w.strangerP, "reward", w.main))).toEqual(unknown);
    expect(await errorOf(await get(w.strangerP, "ingot", w.main))).toEqual(unknown);
    // And the other way round.
    expect(await errorOf(await get(w.meP, "reward", w.strangersReward))).toEqual(unknown);
  });

  it("[P3-12] a recap URL is the caller's own month: no recap that month → 404 (another customer has one)", async () => {
    const w = await world();
    expect((await get(w.strangerP, "recap", "2026-11")).status).toBe(404);
    // The stranger's own recap for the month is theirs, drawn from their numbers (a different card).
    await recap(w.stranger, "2026-11", 9, "Elsewhere");
    const theirs = await get(w.strangerP, "recap", "2026-11");
    const mine = await get(w.meP, "recap", "2026-11");
    expect(theirs.status).toBe(200);
    expect(mine.status).toBe(200);
    expect(theirs.headers.get("etag")).not.toBe(mine.headers.get("etag"));
    await theirs.body?.cancel();
    await mine.body?.cancel();
  }, 20_000);

  it("[P3-12] the shop's owner and an admin owner get 404 for the customer's reward (customer reads only)", async () => {
    const w = await world();
    expect((await get(w.ownerP, "reward", w.main)).status).toBe(404);
    expect((await get(w.adminP, "reward", w.main)).status).toBe(404);
    expect((await get(w.adminP, "recap", "2026-11")).status).toBe(404);
  });

  it("[P3-12] signed out → 401 before anything is read", async () => {
    const w = await world();
    const res = await get(null, "reward", w.main);
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).not.toBe("image/png");
  });

  it.each([
    ["badge", "2026-11", ""],
    ["recap", "2026-13", ""],
    ["recap", "2026-11", "?size=square"],
    ["reward", "not-a-uuid", ""],
    ["ingot", "2026-11", ""],
  ])("[P3-12] kind %s, subject %s%s → 404", async (kind, subject, query) => {
    const w = await world();
    const res = await get(w.meP, kind, subject, query);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("[P3-12] Me's recap read", () => {
  it("[P3-12] the newest own recap among the shown months, never another customer's", async () => {
    const w = await world();
    await recap(w.me, "2026-10", 2, "Brew & Bloom Café");
    await recap(w.stranger, "2026-12", 7, "Elsewhere");
    const scope = mintCustomerScope({ userId: w.me });
    expect(await readOwnLatestRecap(scope, ["2026-12", "2026-11"])).toEqual({
      month: "2026-11",
      visits: 5,
      gold: 400,
      ingots: 1,
      favouriteShopName: "Brew & Bloom Café",
    });
    expect((await readOwnLatestRecap(scope, ["2026-10", "2026-09"]))?.month).toBe("2026-10");
    expect(await readOwnLatestRecap(scope, ["2026-09", "2026-08"])).toBeNull();
    expect(
      await readOwnLatestRecap(mintCustomerScope({ userId: w.stranger }), ["2026-11", "2026-10"]),
    ).toBeNull();
  });
});
