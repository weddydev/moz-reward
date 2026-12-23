import "server-only";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import type { OfferSegment } from "@/lib/offers/rules";
import {
  birthdayExpiresAt,
  birthdayMatches,
  isWinbackThreshold,
  DEFAULT_WINBACK_DAYS,
  winbackDueBefore,
  winbackRepeatFrom,
} from "@/lib/suggestions";
import { addDays, londonDate } from "@/lib/time";
import { testOwnerDb as db, type Transaction } from "@/server/db/client";
import {
  customerProfiles,
  memberships,
  offers,
  outbox,
  privateOffers,
  privateOfferTargets,
  suggestionSettings,
} from "@/server/db/schema";
import {
  marketingNoticesSql,
  type PrivateOfferDelivery,
  privateOfferCategory,
  privateRecipientsSql,
} from "@/server/repos/marketing";
import { birthdayInsertSql, winbackInsertSql } from "@/server/repos/suggestions";
import { makeCustomerProfile, makeMembership, makeUser } from "./factories";

/**
 * P3-10 (journey 8) test hooks. E2E has no worker and the web process no system pool (P0-20), so the suggestion runs
 * and the private-offer delivery run here as `moz_worker` on the owner connection, with the jobs' own statements
 * (`birthdayInsertSql`, `winbackInsertSql`, `privateRecipientsSql`): the consent rule, the cycle keys and the cap are
 * the real ones. The jobs themselves: tests/integration/suggestions.test.ts and private-offers.test.ts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = 500;

function asWorker<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE moz_worker`);
    return fn(tx);
  });
}

export type SuggestionMemberInput = {
  shopId: string;
  /** A signed-in customer of the spec (their profile exists); without it a new customer is made. */
  userId?: string | undefined;
  name: string;
  /** The birthday this many UK days from today (null: none stored). */
  birthdayInDays: number | null;
  /** The join answer (null: never asked). */
  optIn: boolean | null;
  /** Joined, and last visited, this many days ago (null: no visit since the join). */
  joinedDaysAgo: number;
  lastVisitDaysAgo: number | null;
};

/** A member of the shop with a name, birthday, consent answer and visit history. Ids. */
export async function makeSuggestionMember(
  input: SuggestionMemberInput,
): Promise<{ userId: string; membershipId: string }> {
  const now = Date.now();
  let userId = input.userId;
  if (!userId) {
    const user = await makeUser({ name: input.name, password: null });
    await makeCustomerProfile(user.id, { fullName: input.name });
    userId = user.id;
  }
  const birthday =
    input.birthdayInDays === null
      ? { birthdayDay: null, birthdayMonth: null }
      : (() => {
          const [, m, d] = addDays(londonDate(new Date(now)), input.birthdayInDays)
            .split("-")
            .map(Number) as [number, number, number];
          return { birthdayDay: d, birthdayMonth: m };
        })();
  await db()
    .update(customerProfiles)
    .set({ fullName: input.name, ...birthday })
    .where(eq(customerProfiles.userId, userId));
  const membership = await makeMembership(userId, input.shopId, {
    marketingOptIn: input.optIn,
    joinedAt: new Date(now - input.joinedDaysAgo * DAY_MS),
    lastVisitAt:
      input.lastVisitDaysAgo === null ? null : new Date(now - input.lastVisitDaysAgo * DAY_MS),
  });
  return { userId, membershipId: membership.id };
}

/** The member mutes the shop (the send-time re-check then closes their suggestion unsent). */
export async function muteMember(shopId: string, userId: string): Promise<void> {
  await db()
    .update(memberships)
    .set({ muted: true })
    .where(and(eq(memberships.shopId, shopId), eq(memberships.userId, userId)));
}

/** The 06:00 birthday and 06:30 win-back runs for one shop, now. How many drafts each made. */
export async function runSuggestionJobs(
  shopId: string,
): Promise<{ birthday: number; winback: number }> {
  const now = new Date();
  const [settings] = await db()
    .select({ winbackDays: suggestionSettings.winbackDays })
    .from(suggestionSettings)
    .where(eq(suggestionSettings.shopId, shopId));
  const days = settings?.winbackDays ?? DEFAULT_WINBACK_DAYS;
  const threshold = isWinbackThreshold(days) ? days : DEFAULT_WINBACK_DAYS;
  const matches = birthdayMatches(now).map((m) => ({
    ...m,
    expiresAt: birthdayExpiresAt(m.cycle),
  }));
  return asWorker(async (tx) => {
    const count = (rows: Iterable<{ inserted: boolean }>) =>
      [...rows].filter((r) => r.inserted).length;
    const birthday = count(
      await tx.execute<{ id: string; inserted: boolean }>(
        birthdayInsertSql({ shopId, matches, after: null, limit: PAGE, now }),
      ),
    );
    const winback = count(
      await tx.execute<{ id: string; inserted: boolean }>(
        winbackInsertSql({
          shopId,
          dueBefore: winbackDueBefore(now, threshold),
          repeatFrom: winbackRepeatFrom(now),
          after: null,
          limit: PAGE,
          now,
        }),
      ),
    );
    return { birthday, winback };
  });
}

/**
 * The worker's `notifications:private-offer` for the shop's queued sends: the members of each target who accept the
 * shop's marketing get the offer and its inbox notice (the job's own statements). The push is the integration suite's.
 */
export async function runPrivateOfferJobs(shopId: string): Promise<number> {
  const now = new Date();
  const jobs = await db()
    .select({
      id: outbox.id,
      offerId: offers.id,
      ageRestricted: offers.ageRestricted,
      membershipId: privateOfferTargets.membershipId,
      segment: sql<OfferSegment | null>`${privateOfferTargets.segment}`,
      origin: sql<"birthday" | "winback" | null>`(SELECT s.kind FROM suggestions s
                                                  WHERE s.offer_id = ${offers.id} LIMIT 1)`,
    })
    .from(outbox)
    .innerJoin(offers, sql`${offers.id}::text = ${outbox.payload}->'data'->>'offerId'`)
    .innerJoin(privateOfferTargets, eq(privateOfferTargets.offerId, offers.id))
    .where(
      and(
        eq(outbox.jobName, "private-offer"),
        eq(offers.shopId, shopId),
        eq(offers.status, "live"),
        gt(offers.endsAt, now),
        isNull(outbox.dispatchedAt),
      ),
    );
  let sent = 0;
  for (const job of jobs) {
    const target = job.membershipId
      ? { membershipId: job.membershipId }
      : job.segment
        ? { segment: job.segment }
        : null;
    if (!target) continue;
    const delivery: PrivateOfferDelivery = {
      offerId: job.offerId,
      shopId,
      ageRestricted: job.ageRestricted,
      origin: job.origin,
      target,
    };
    sent += await asWorker(async (tx) => {
      const rows = await tx.execute<{ id: string; user_id: string; sent: boolean }>(
        privateRecipientsSql(delivery, { after: null, limit: PAGE, now }),
      );
      const got = [...rows].filter((r) => r.sent);
      if (got.length > 0)
        await tx.execute(
          marketingNoticesSql(
            got.map((r) => ({ id: newId(), userId: r.user_id })),
            {
              createdAt: now,
              shopId,
              type:
                job.origin === "birthday"
                  ? "birthday_offer"
                  : job.origin === "winback"
                    ? "winback_offer"
                    : "private_offer",
              category: privateOfferCategory(job.origin),
              payload: { shopId, offerId: job.offerId },
              adultsOnly: job.ageRestricted,
            },
          ),
        );
      return got.length;
    });
  }
  if (jobs.length > 0)
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(
        inArray(
          outbox.id,
          jobs.map((j) => j.id),
        ),
      );
  return sent;
}

/** Private offers the member holds at the shop (what reached them). */
export async function privateOffersHeld(shopId: string, userId: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(privateOffers)
    .innerJoin(memberships, eq(memberships.id, privateOffers.membershipId))
    .where(and(eq(privateOffers.shopId, shopId), eq(memberships.userId, userId)));
  return row?.count ?? 0;
}
