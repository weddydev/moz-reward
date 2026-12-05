import "server-only";
import { planAllows } from "@/lib/plan-state";
import {
  birthdayExpiresAt,
  birthdayMatches,
  winbackDueBefore,
  winbackRepeatFrom,
} from "@/lib/suggestions";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { transaction } from "@/server/repos/_base";
import { shopPlanGate } from "@/server/repos/plan-states";
import {
  closeStaleSuggestions,
  insertBirthdaySuggestions,
  insertWinbackSuggestions,
  readSuggestionSettings,
  suggestionShopsPage,
} from "@/server/repos/suggestions";
import { effectiveStatusOf } from "./plan-guard";

/**
 * `scheduled:suggestions-birthday` (06:00 UK) and `scheduled:suggestions-winback` (06:30 UK) (P3-10, PRODUCT §10):
 * draft suggestions into each shop's inbox. Nothing is sent: the owner decides each one. Idempotent: a draft is unique
 * per shop, member, kind and cycle, so a re-run (or a retry after a crash) adds nothing. Each shop is one transaction,
 * so a failure leaves the shops before it done. A shop whose effective state can't create offers (restricted,
 * suspended, closed, pending) gets no new drafts; its stale ones are still closed.
 */

/** Shops read per page, and members drafted per statement. */
const SHOPS_PAGE = 200;
const MEMBERS_PAGE = 500;

type Totals = { shops: number; created: number; expired: number; withdrawn: number };

/** `only`: one shop's run (tests, and an on-demand run later); the schedule runs every shop. */
export type SuggestionRunOptions = { shopId?: string };

async function forEachShop(
  scope: SystemScope,
  now: Date,
  only: SuggestionRunOptions,
  draft: (tx: Transaction, shopId: string) => Promise<number>,
): Promise<Totals> {
  const totals: Totals = { shops: 0, created: 0, expired: 0, withdrawn: 0 };
  let after: string | null = null;
  for (;;) {
    const page: { ids: string[]; last: string | null } = await suggestionShopsPage(scope, {
      after,
      limit: SHOPS_PAGE,
      ...only,
    });
    for (const shopId of page.ids) {
      await transaction(scope, async (tx) => {
        const closed = await closeStaleSuggestions(scope, tx, shopId, now);
        totals.expired += closed.expired;
        totals.withdrawn += closed.withdrawn;
        const gate = await shopPlanGate(scope, tx, shopId);
        if (!gate || !planAllows("offer-create", effectiveStatusOf(gate, now))) return;
        totals.shops += 1;
        totals.created += await draft(tx, shopId);
      });
    }
    after = page.last;
    if (!after) return totals;
  }
}

/** Pages through one shop's members until a page comes back short. */
async function drain(
  step: (after: string | null) => Promise<{ inserted: number; last: string | null }>,
): Promise<number> {
  let created = 0;
  let after: string | null = null;
  for (;;) {
    const page = await step(after);
    created += page.inserted;
    after = page.last;
    if (!after) return created;
  }
}

/** Birthdays from tomorrow to 7 days ahead (London dates), one draft per member and birthday. */
export function createBirthdaySuggestions(
  scope: SystemScope,
  now: Date = new Date(),
  only: SuggestionRunOptions = {},
): Promise<Totals> {
  const matches = birthdayMatches(now).map((m) => ({
    ...m,
    expiresAt: birthdayExpiresAt(m.cycle),
  }));
  return forEachShop(scope, now, only, (tx, shopId) =>
    drain((after) =>
      insertBirthdaySuggestions(scope, tx, { shopId, matches, after, limit: MEMBERS_PAGE, now }),
    ),
  );
}

/** Members past the shop's threshold (30/60/90 days), at most one win-back per 60 days (sent or skipped). */
export function createWinbackSuggestions(
  scope: SystemScope,
  now: Date = new Date(),
  only: SuggestionRunOptions = {},
): Promise<Totals> {
  const repeatFrom = winbackRepeatFrom(now);
  return forEachShop(scope, now, only, async (tx, shopId) => {
    const { winbackDays } = await readSuggestionSettings(scope, shopId, tx);
    const dueBefore = winbackDueBefore(now, winbackDays);
    return drain((after) =>
      insertWinbackSuggestions(scope, tx, {
        shopId,
        dueBefore,
        repeatFrom,
        after,
        limit: MEMBERS_PAGE,
        now,
      }),
    );
  });
}
