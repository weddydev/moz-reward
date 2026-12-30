import "server-only";
import { eq, sql } from "drizzle-orm";
import type { YearMonth } from "@/lib/age";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { ageRefusals, customerProfiles } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

/**
 * P4-03 18+ confirmation (plan `docs/phases/P4-03-plan.md` §2, §4, §9 MUST 6–8, SHOULD 3; migration 0126). The
 * definer `customer_confirm_adult` (owner moz_age) is the only writer of the flag and of a refusal; the web role reads
 * the caller's own state, and an admin Owner or Support reads and clears a refusal (RLS `age_refusals_admin_*`).
 */

/** The definer's answers: the birth month and year are never stored, logged or returned. */
export type ConfirmAdultOutcome =
  "confirmed" | "already" | "under_18" | "under_13" | "locked" | "invalid" | "forbidden";

export async function confirmAdultInDb(
  scope: CustomerScope,
  born: YearMonth,
  tx?: Transaction,
): Promise<ConfirmAdultOutcome> {
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: ConfirmAdultOutcome }>(
        sql`SELECT public.customer_confirm_adult(${born.year}::int, ${born.month}::int) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "forbidden";
}

export type OwnAgeState = { adult: boolean; refusedAt: Date | null; lockedUntil: Date | null };

/**
 * The caller's own 18+ flag, under-18 answer date and lock end (the Me row and the age sheet's lock). The lock end is
 * SQL's `refused_at + interval '12 months'` while `customer_confirm_adult` still refuses (`refused_at > now() -
 * interval '12 months'`), so the screen and the definer agree to the minute (a 29 Feb answer ends on 28 Feb).
 */
export async function readOwnAgeState(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<OwnAgeState> {
  return withScope(
    scope,
    async (db) => {
      const [profile] = await db
        .select({ adult: customerProfiles.isAdultConfirmed })
        .from(customerProfiles)
        .where(ownedBy(customerProfiles.userId, scope));
      const [refusal] = await db
        .select({
          refusedAt: ageRefusals.refusedAt,
          lockedUntil:
            sql<Date | null>`CASE WHEN ${ageRefusals.refusedAt} > now() - interval '12 months'
          THEN ${ageRefusals.refusedAt} + interval '12 months' END`.mapWith(ageRefusals.refusedAt),
        })
        .from(ageRefusals)
        .where(ownedBy(ageRefusals.userId, scope));
      return {
        adult: profile?.adult ?? false,
        refusedAt: refusal?.refusedAt ?? null,
        lockedUntil: refusal?.lockedUntil ?? null,
      };
    },
    tx,
  );
}

export type AdminAgeCheck = { adultConfirmedAt: Date | null; refusedAt: Date | null };

/** One account's 18+ date and under-18 answer date, inside the caller's audited read (`adminRead`). */
export async function readAgeCheckOf(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<AdminAgeCheck> {
  // admin-scope: inside the service's adminRead (audited); one account named, no birth data exists to read
  return withScope(
    scope,
    async (db) => {
      const [profile] = await db
        .select({
          adult: customerProfiles.isAdultConfirmed,
          at: customerProfiles.adultConfirmedAt,
        })
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, userId));
      const [refusal] = await db
        .select({ refusedAt: ageRefusals.refusedAt })
        .from(ageRefusals)
        .where(eq(ageRefusals.userId, userId));
      return {
        adultConfirmedAt: profile?.adult ? (profile.at ?? null) : null,
        refusedAt: refusal?.refusedAt ?? null,
      };
    },
    tx,
  );
}

/** Deletes one account's under-18 answer (RLS: admin Owner or Support only); true when there was one. */
export async function deleteAgeRefusal(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<boolean> {
  // admin-scope: an audited write on the one account named (the service writes the audit row in this transaction)
  const rows = await withScope(
    scope,
    (db) =>
      db
        .delete(ageRefusals)
        .where(eq(ageRefusals.userId, userId))
        .returning({ userId: ageRefusals.userId }),
    tx,
  );
  return rows.length > 0;
}
