import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackAction } from "@/features/reviews/actions";
import { newId } from "@/lib/id";
import { setDeviceTestContext, settleDeviceSignals } from "@/server/auth/device-signal";
import {
  REVIEW_LISTING_IDS,
  REVIEW_SELLER_CODE,
  REVIEW_SELLER_ID,
  REVIEW_SHOP_CODE,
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
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  deviceSignals,
  featureFlags,
  feedback,
  gamePlatformSettings,
  gameSessions,
  outbox,
} from "@/server/db/schema";
import { HANDLERS } from "@/server/jobs/handlers";
import { transaction } from "@/server/repos/_base";
import { startGameSession, submitGameScore } from "@/server/services/game";
import { requestPoints } from "@/server/services/point-requests";
import { loadShopLandingFor } from "@/server/services/shop-landing";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeMembership, makeProgramme, makeShop, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";
import { type Aim, recordGame } from "../support/game-plays";
import { clearOfUkMidnight, todayAgo } from "../support/uk-clock";
import type * as NextCache from "next/cache";

/** W7 part 4a (C-327, docs/plans/review-account.md A4): the review account's list, and the targets it may name. */
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, getAll: () => [], has: () => false }),
}));
vi.mock("next/cache", async (original) => ({
  ...(await original<typeof NextCache>()),
  revalidatePath: () => undefined,
}));

beforeAll(() => clearOfUkMidnight(), 180_000);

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
    const payload = {
      sessionId: null,
      ukDay: "2027-01-01",
      reason: "unknown_session",
      score: 1,
    } as const;
    for (const userId of [REVIEW_USER_ID, other])
      await HANDLERS.fraud["game-flag"]({ ...payload, gameMs: 800, drops: 2 }, {} as never, {
        scope: mintCustomerScope({ userId }),
      });
    const flags = await db().execute<{ user: string }>(
      sql`SELECT details->>'userId' AS "user" FROM fraud_flags`,
    );
    expect([...flags]).toEqual([{ user: other }]);
    const scope = mintCustomerScope({ userId: REVIEW_USER_ID });
    const game = await transaction(scope, (tx) =>
      startGameSession(scope, { shopId: REVIEW_SHOP_ID, staffShopIds: [] }, tx),
    );
    expect(game).toMatchObject({ eligible: false, bonusGold: null });
  });

  it("[P5-13] a points request leaves no device signal for the review account (A7); a customer's leaves one", async () => {
    setDeviceTestContext({
      trusted: "caddy",
      headers: new Headers({
        "x-forwarded-for": "203.0.113.9",
        "user-agent":
          "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      }),
    });
    const ask = async (userId: string, shopId: string) => {
      const scope = mintCustomerScope({ userId });
      const made = await transaction(scope, (tx) =>
        requestPoints(scope, { shopId, idempotencyKey: newId() }, tx),
      );
      expect(made.outcome).toBe("created");
      return settleDeviceSignals();
    };
    const sources = async (userId: string) =>
      (
        await db()
          .select({ source: deviceSignals.source })
          .from(deviceSignals)
          .where(eq(deviceSignals.userId, userId))
      ).map((r) => r.source);
    try {
      await settleDeviceSignals();
      expect(await ask(REVIEW_USER_ID, REVIEW_SHOP_ID)).toEqual([]);
      expect(await sources(REVIEW_USER_ID)).toEqual([]);

      const shop = await makeShop({ status: "active" });
      await makeProgramme(shop.id, 1_000);
      // KI-291: a capture gives up after 200 ms by design; one that did is taken again, by another customer.
      let other = "";
      for (let tries = 0; tries < 5; tries++) {
        other = (await makeUser()).id;
        await makeMembership(other, shop.id);
        if (!(await ask(other, shop.id)).includes("timeout")) break;
      }
      expect(await sources(other)).toEqual(["request"]);
    } finally {
      await settleDeviceSignals();
      setDeviceTestContext(undefined);
    }
  });

  it("[P5-13] a game too perfect to be true: the worker's check flags a customer and skips the review account", async () => {
    await db()
      .insert(featureFlags)
      .values({ key: "game_paused", enabled: false, description: "test" })
      .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: false } });
    await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
    const aims: Aim[] = [...Array<Aim>(25).fill("perfect"), "over"];
    const other = (await makeUser()).id;
    for (const userId of [REVIEW_USER_ID, other]) {
      const scope = mintCustomerScope({ userId });
      const [game] = await db()
        .insert(gameSessions)
        .values({
          userId,
          shopId: null,
          membershipId: null,
          startedAt: new Date(Date.now() - todayAgo(20 * 60_000)),
          ukDay: "2000-01-01",
          weekStart: "2000-01-01",
          eligible: false,
        })
        .returning();
      if (!game) throw new Error("no session");
      const { score, drops } = recordGame(game.seed, aims, { minMs: 400 });
      const claim = { sessionId: game.id, seed: game.seed, score, drops };
      expect(await transaction(scope, (tx) => submitGameScore(scope, claim, tx))).toMatchObject({
        status: "scored",
      });
      const done = await HANDLERS.fraud["game-score-check"]({ sessionId: game.id }, {} as never, {
        scope,
      });
      if (userId === REVIEW_USER_ID) expect(done).toEqual({ skipped: "review-account" });
    }
    const flags = await db().execute<{ user: string }>(
      sql`SELECT details->>'userId' AS "user" FROM fraud_flags`,
    );
    expect([...flags]).toEqual([{ user: other }]);
  });

  it("[P5-13] COMPLIANCE §1: the review shop answers 1 to 5 stars the same, and its page offers the same after each", async () => {
    const reviewer = mintCustomerScope({ userId: REVIEW_USER_ID });
    const p = await as(REVIEW_USER_ID);
    const page = () => loadShopLandingFor(reviewer, REVIEW_SHOP_CODE);
    const before = await page();
    // What the rating sheet gets from the page: no Google page to post on, whatever the stars.
    expect(before).toMatchObject({ kind: "live", shop: { googlePlaceId: null } });
    const jobs = () =>
      db()
        .select({ queue: outbox.queue, job: outbox.jobName })
        .from(outbox)
        .orderBy(outbox.queue, outbox.jobName);
    const seen: unknown[] = [];
    for (const stars of [1, 2, 3, 4, 5]) {
      await db().delete(outbox);
      const answer = await runAsPrincipal(p, () =>
        sendFeedbackAction({
          shopId: REVIEW_SHOP_ID,
          stars,
          chips: [],
          note: "Good coffee.",
          receiptId: null,
          idempotencyKey: newId(),
        }),
      );
      const [row] = await db()
        .select({ chips: feedback.chips, note: feedback.note, aiUsed: feedback.aiUsed })
        .from(feedback)
        .where(eq(feedback.stars, stars));
      seen.push({ answer, row, jobs: await jobs(), page: await page() });
    }
    expect(seen[0]).toMatchObject({
      answer: { ok: true, data: { sent: true } },
      row: { note: "Good coffee." },
      page: before,
    });
    for (const one of seen) expect(one).toEqual(seen[0]);
  });
});
