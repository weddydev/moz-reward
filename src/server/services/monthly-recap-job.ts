import "server-only";
import {
  buildRecap,
  type Recap,
  rankVisitedShops,
  type RecapShopRow,
  recapRunMonth,
} from "@/lib/recap";
import type { SystemScope } from "@/server/authz/scope";
import { notifyMarketing } from "@/server/notifications/marketing";
import { MAX_TARGETS } from "@/server/realtime/publish";
import { transaction } from "@/server/repos/_base";
import {
  insertRecaps,
  pushKey,
  recapCandidates,
  recapPushShops,
  recapShopRows,
} from "@/server/repos/recaps";

/**
 * `scheduled:monthly-recap` (P3-12; PRODUCT §10 "Monthly recap"; plan `docs/plans/P3-12.md`): on the 1st at 09:00 UK,
 * each customer with at least one visit in the previous UK calendar month gets their recap (Me) and one marketing push
 * (category "rewards"). The push goes only if the customer accepts marketing at a shop they visited that month (opted
 * in, not muted, category on; DECISIONS 4 Dec), sent from the first such shop in favourite order; the dispatcher's
 * send-time rules (quiet hours, 5 per rolling 7 days) apply as for every marketing push. Never email.
 *
 * Idempotent: a recap is unique per customer and month and inserted `ON CONFLICT DO NOTHING`; only the rows a run
 * inserted are pushed, in the same transaction, so a re-run (or a retry after a crash) sends no second recap or push.
 * Customers go in chunks, one transaction each: a failure leaves the chunks before it done, and the retry skips them.
 */

/** Customers per transaction. */
const CHUNK = 200;

export type MonthlyRecapResult = { customers: number; created: number; pushed: number };

/** `userIds`: only these customers (tests; the schedule runs everyone with a visit). */
export type MonthlyRecapOptions = { userIds?: readonly string[] };

type Built = { userId: string; recap: Recap; ranked: RecapShopRow[] };

export async function runMonthlyRecap(
  scope: SystemScope,
  now: Date = new Date(),
  only: MonthlyRecapOptions = {},
): Promise<MonthlyRecapResult> {
  const month = recapRunMonth(now);
  const users = await recapCandidates(scope, month, only.userIds);
  const result: MonthlyRecapResult = { customers: users.length, created: 0, pushed: 0 };
  for (let i = 0; i < users.length; i += CHUNK) {
    const chunk = users.slice(i, i + CHUNK);
    await transaction(scope, async (tx) => {
      const rows = await recapShopRows(scope, tx, month, chunk);
      const built: Built[] = [];
      for (const userId of chunk) {
        const shopRows = rows.get(userId) ?? [];
        const recap = buildRecap(month.month, shopRows);
        if (recap) built.push({ userId, recap, ranked: rankVisitedShops(shopRows) });
      }
      const inserted = await insertRecaps(
        scope,
        tx,
        built.map((b) => ({ ...b.recap, userId: b.userId })),
      );
      result.created += inserted.size;
      const fresh = built.filter((b) => inserted.has(b.userId));
      const accepts = await recapPushShops(
        scope,
        tx,
        fresh.map((b) => b.userId),
        [...new Set(fresh.flatMap((b) => b.ranked.map((r) => r.shopId)))],
      );
      // Each customer's push comes from their first visited shop (favourite order) that accepts it.
      const byShop = new Map<string, string[]>();
      for (const b of fresh) {
        const from = b.ranked.find((r) => accepts.has(pushKey(b.userId, r.shopId)));
        if (!from) continue;
        byShop.set(from.shopId, [...(byShop.get(from.shopId) ?? []), b.userId]);
      }
      for (const [shopId, userIds] of byShop) {
        for (let j = 0; j < userIds.length; j += MAX_TARGETS) {
          result.pushed += await notifyMarketing(
            scope,
            tx,
            userIds.slice(j, j + MAX_TARGETS),
            {
              type: "monthly_recap",
              shopId,
              payload: { shopId, month: month.month },
              adultsOnly: false,
            },
            now,
          );
        }
      }
    });
  }
  return result;
}
