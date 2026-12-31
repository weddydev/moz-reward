import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_CODE,
  REVIEW_SELLER_ID,
  REVIEW_SHOP_ID,
  REVIEW_USER_ID,
} from "@/server/auth/review-account";
import {
  assertReviewMay,
  assertReviewTarget,
  REVIEW_ACTIONS,
  REVIEW_REFUSAL,
} from "@/server/auth/review-actions";
import { requireCustomer } from "@/server/authz";
import { loadPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { transaction } from "@/server/repos/_base";
import { startGameSession, submitGameScore } from "@/server/services/game";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";

/** W7 part 4a (C-327, docs/plans/review-account.md A4): the review account's list, and the targets it may name. */
const as = (userId: string) =>
  loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });

async function verdict(userId: string, name: string, input: unknown): Promise<string> {
  const p = await as(userId);
  try {
    assertReviewMay(p, name);
    await assertReviewTarget(p, name, input, await requireCustomer(p));
    return "ok";
  } catch (err) {
    return (err as Error).message;
  }
}

const flagJobs = async (): Promise<number> => {
  const [row] = await db().execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM outbox WHERE job_name = 'game-flag'`,
  );
  return row?.n ?? 0;
};

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
});

describe("[P5-13] W7 part 4a: what the review account may do", () => {
  it("the constants are the seeded rows", async () => {
    const [row] = await db().execute<{ code: string; ids: string[] }>(sql`
      SELECT (SELECT seller_code FROM marketplace_sellers WHERE user_id = ${REVIEW_SELLER_ID}) AS code,
             (SELECT array_agg(id::text ORDER BY id) FROM listings WHERE seller_id = ${REVIEW_SELLER_ID}) AS ids`);
    expect(row).toEqual({ code: REVIEW_SELLER_CODE, ids: [...REVIEW_LISTING_IDS] });
  });

  it("refuses what isn't on the list, an action nobody has written yet included; nobody else is affected", async () => {
    const other = (await makeUser()).id;
    for (const name of ["me.profile.update", "me.account.delete", "join.shop", "not.written.yet"]) {
      expect(REVIEW_ACTIONS.has(name)).toBe(false);
      expect(await verdict(REVIEW_USER_ID, name, {})).toBe(REVIEW_REFUSAL);
      expect(await verdict(other, name, {})).toBe("ok");
    }
  });

  it.each([
    ["feedback.send", { shopId: REVIEW_SHOP_ID }, { shopId: newId() }],
    ["points.request", { shopId: REVIEW_SHOP_ID }, { shopId: newId() }],
    ["membership.mute", { shopId: REVIEW_SHOP_ID }, {}],
    ["game.start", { shopId: null }, { shopId: newId() }],
    ["game.start", { shopId: REVIEW_SHOP_ID }, {}],
    ["game.board", { shopId: REVIEW_SHOP_ID }, { shopId: newId() }],
    ["market.reveal", { listingId: REVIEW_LISTING_IDS[0] }, { listingId: newId() }],
    ["market.seller.block", { sellerCode: REVIEW_SELLER_CODE }, { sellerCode: "aaaaaaaaaaaa" }],
    ["market.seller.block", { listingId: REVIEW_LISTING_IDS[1] }, { listingId: newId() }],
    ["market.seller.unblock", { sellerCode: REVIEW_SELLER_CODE }, { sellerCode: "aaaaaaaaaaaa" }],
    [
      "moderation.report",
      { kind: "listing", targetId: REVIEW_LISTING_IDS[2] },
      { kind: "offer", targetId: REVIEW_LISTING_IDS[2] },
    ],
  ])("%s: its own target passes, another is refused", async (name, inside, outside) => {
    expect(await verdict(REVIEW_USER_ID, name, inside)).toBe("ok");
    expect(await verdict(REVIEW_USER_ID, name, outside)).toBe(REVIEW_REFUSAL);
  });

  it("an offer that isn't the review shop's can't be claimed or saved", async () => {
    for (const name of ["offer-claims.claim", "offers-feed.save"])
      expect(await verdict(REVIEW_USER_ID, name, { offerId: newId() })).toBe(REVIEW_REFUSAL);
  });

  it("the game: a play for the review shop earns nothing, and a refused score raises no fraud flag for it alone", async () => {
    const other = (await makeUser()).id;
    const claim = { sessionId: newId(), seed: 1, score: 1, drops: [400, 400] };
    for (const [userId, flags] of [
      [REVIEW_USER_ID, 0],
      [other, 1],
    ] as const) {
      const scope = mintCustomerScope({ userId });
      const before = await flagJobs();
      expect(await transaction(scope, (tx) => submitGameScore(scope, claim, tx))).toEqual({
        status: "unverified",
      });
      expect((await flagJobs()) - before).toBe(flags);
    }
    const scope = mintCustomerScope({ userId: REVIEW_USER_ID });
    const game = await transaction(scope, (tx) =>
      startGameSession(scope, { shopId: REVIEW_SHOP_ID, staffShopIds: [] }, tx),
    );
    expect(game).toMatchObject({ eligible: false, bonusGold: null });
  });
});
