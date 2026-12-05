import "server-only";
import { dueReminder, planStatusOn, PLAN_WINDOWS, type PlanDates } from "@/lib/plan-state";
import { addDays, londonDate, londonDayStart } from "@/lib/time";
import type { SystemScope } from "@/server/authz/scope";
import { notify } from "@/server/notifications/notify";
import { transaction } from "@/server/repos/_base";
import {
  FIRST_SHOP_KEY,
  lockPlanCandidates,
  planOwnerIds,
  recordPlanReminder,
  sentPlanRemindersOf,
  setPlanStatus,
} from "@/server/repos/plan-states";
import { audit } from "./audit";
import { invalidateShopLanding } from "./shop-landing";

/** Shops per transaction, and the most pages one run works through (25,000 near-expiry shops a day). */
export const PLAN_BATCH = 500;
export const PLAN_MAX_BATCHES = 50;

export type PlanStatesRun = {
  checked: number;
  transitioned: number;
  reminded14: number;
  reminded7: number;
  reminded1: number;
  /** Stopped at PLAN_MAX_BATCHES with shops left (the rest waits for tomorrow; the sweep alarm shows it). */
  capped: boolean;
};

/**
 * Daily at 07:00 UK time (P2-10, PRODUCT §15; plan `docs/phases/P2-10-plan.md` §2). One keyset sweep over the
 * shops whose monthly plan is within 14 days of its expiry or past it, or whose stored state isn't `active`;
 * each page in its own transaction:
 *
 * 1. Stores the state the dates give today (`planStatusOn`), compare-and-set on the locked row, with one
 *    `plan.transition` audit row per change. A missed day catches up; a renewal in grace or restricted goes back
 *    to active.
 * 2. Sends the renewal reminder that is due (`dueReminder`: 14, 7 or 1 days before, each once per expiry): the
 *    `plan_reminders` row and the owners' `plan_reminder` notice (in-app + email) commit together. A shop with no
 *    active owner yet records nothing, so the owner who accepts the invite still gets it.
 *
 * Idempotent: a second run the same day (or a retry) changes and sends nothing. `now` is injected (ENGINEERING
 * §8). `shopId` runs it for one shop (queued by a renewal, so the stored state is right at once).
 */
export async function runPlanStates(
  scope: SystemScope,
  now: Date = new Date(),
  opts: { batch?: number; shopId?: string } = {},
): Promise<PlanStatesRun> {
  const batch = opts.batch ?? PLAN_BATCH;
  const today = londonDate(now);
  const horizon = addDays(today, PLAN_WINDOWS.expiringDays);
  const settledBefore = addDays(today, -PLAN_WINDOWS.graceDays);
  const noticeAt = londonDayStart(now);
  const run: PlanStatesRun = {
    checked: 0,
    transitioned: 0,
    reminded14: 0,
    reminded7: 0,
    reminded1: 0,
    capped: false,
  };

  let after = FIRST_SHOP_KEY;
  let batches = 0;
  for (;;) {
    if (batches++ === PLAN_MAX_BATCHES) {
      run.capped = true;
      break;
    }
    const moved: string[] = [];
    const page = await transaction(scope, async (tx) => {
      const rows = await lockPlanCandidates(scope, tx, {
        afterId: after,
        horizon,
        settledBefore,
        limit: batch,
        ...(opts.shopId ? { onlyShopId: opts.shopId } : {}),
      });
      const sent = await sentPlanRemindersOf(scope, tx, rows);
      for (const shop of rows) {
        run.checked += 1;
        const plan: PlanDates = { type: "monthly", expiresOn: shop.expiresOn };
        const next = planStatusOn(plan, today);
        if (
          next !== shop.status &&
          (await setPlanStatus(scope, tx, { shopId: shop.shopId, from: shop.status, to: next }))
        ) {
          run.transitioned += 1;
          moved.push(shop.shopCode);
          await audit(tx, {
            actor: scope,
            action: "plan.transition",
            entity: "shop",
            entityId: shop.shopId,
            meta: { from: shop.status, to: next, today, expiresOn: shop.expiresOn },
          });
        }

        const due = dueReminder({
          plan,
          expirySetOn: shop.expirySetOn,
          sent: sent.get(shop.shopId) ?? [],
          today,
        });
        if (due === null) continue;
        const owners = await planOwnerIds(scope, tx, shop.shopId);
        if (owners.length === 0) continue;
        const reminder = { shopId: shop.shopId, expiresOn: shop.expiresOn, daysBefore: due };
        if (!(await recordPlanReminder(scope, tx, reminder))) continue;
        await notify(scope, tx, owners, {
          type: "plan_reminder",
          shopId: shop.shopId,
          payload: reminder,
          dedupe: {
            key: `plan-reminder:${shop.shopId}:${shop.expiresOn}:${String(due)}`,
            createdAt: noticeAt,
          },
        });
        run[`reminded${String(due) as "14" | "7" | "1"}`] += 1;
      }
      return rows;
    });
    // The landing page carries the shop's state: drop each moved shop's cached copy after the commit (P1-02).
    for (const code of moved) await invalidateShopLanding(code);
    const last = page.at(-1);
    if (!last || page.length < batch) break;
    after = last.shopId;
  }
  return run;
}
