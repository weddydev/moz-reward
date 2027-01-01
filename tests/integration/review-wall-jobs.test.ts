import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { recapMonthOf } from "@/lib/recap";
import { REVIEW_SHOP_ID, REVIEW_USER_ID } from "@/server/auth/review-account";
import { mintCustomerScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { HANDLERS } from "@/server/jobs/handlers";
import { transaction } from "@/server/repos/_base";
import { broadcastShopPage } from "@/server/repos/broadcasts";
import { recapCandidates } from "@/server/repos/recaps";
import { fixedPeople } from "@/server/repos/shop-move-import";
import { suggestionShopsPage } from "@/server/repos/suggestions";
import { weeklyEmailShopsPage } from "@/server/repos/weekly-owner-emails";
import { isSeededShop } from "@/server/shop-move/seeded";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeCustomerProfile, makeMembership, makeShop, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";

/** W7 part 4b-3 (C-327, docs/plans/review-account.md A7): jobs read as moz_worker, which the 0168 policies don't cover. */
const SYSTEM = systemScope("review wall jobs tests");
const OCT = recapMonthOf("2026-10");
let real: Awaited<ReturnType<typeof makeShop>>;
let member = "";

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  real = await makeShop();
  member = (await makeUser()).id;
  await makeCustomerProfile(member);
  await makeMembership(member, real.id);
  // One October visit on every card: the review customer's too.
  await db().execute(sql`INSERT INTO ledger_entries
      (id, membership_id, shop_id, type, points, idempotency_key, created_at)
    SELECT gen_random_uuid(), m.id, m.shop_id, 'earn', 100, gen_random_uuid()::text, '2026-10-12T12:00:00Z'
      FROM memberships m`);
});

describe("[P5-13] W7: the jobs leave the review shop and its customer out", () => {
  it("[P5-13] W7: the monthly recap picks the real member only", async () => {
    expect(await recapCandidates(SYSTEM, OCT)).toEqual([member]);
    expect(await recapCandidates(SYSTEM, OCT, [REVIEW_USER_ID])).toEqual([]);
  });

  it("[P5-13] W7: broadcasts, the weekly owner email and offer suggestions visit the real shop only", async () => {
    const reached = await transaction(SYSTEM, (tx) => broadcastShopPage(SYSTEM, tx, null, 10));
    expect(reached.map((s) => s.id)).toEqual([real.id]);
    const page = { after: null, limit: 10 };
    expect((await weeklyEmailShopsPage(SYSTEM, page)).ids).toEqual([real.id]);
    expect((await suggestionShopsPage(SYSTEM, page)).ids).toEqual([real.id]);
  });

  it("[P5-13] W7: a points request from far away raises no fraud flag for the reviewer", async () => {
    const requestId = newId();
    // The handler answers before it reads the request, so the id need not exist.
    const result = await HANDLERS.fraud["request-distance"](
      { requestId, distanceKm: 8000 },
      {} as never,
      { scope: mintCustomerScope({ userId: REVIEW_USER_ID }) },
    );
    expect(result).toEqual({ skipped: "review-account" });
    const [row] = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM fraud_flags`,
    );
    expect(row?.n).toBe(0);
  });

  it("[P5-13] W7: the shop move takes neither the shop nor the people", () => {
    expect(isSeededShop({ id: REVIEW_SHOP_ID })).toBe(true);
    expect(isSeededShop(real)).toBe(false);
    expect(fixedPeople().has(REVIEW_USER_ID)).toBe(true);
  });
});
