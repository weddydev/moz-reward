/**
 * P4-03 18+ confirmation (PRODUCT §3, §13; COMPLIANCE §7; plan `docs/phases/P4-03-plan.md` §2, §4, §9 MUST 5–8).
 * The confirmation itself lives on `customer_profiles` (`is_adult_confirmed`, `adult_confirmed_at`); the birth month
 * and year are checked once by `customer_confirm_adult` (definer, owner moz_age) and never stored.
 */
import { index, pgTable, uuid } from "drizzle-orm/pg-core";
import { tz } from "./_columns";
import { users } from "./auth";

/**
 * An under-18 answer: only the date it was given, so the customer isn't asked again for 12 months (plan D2, §9 MUST
 * 7/8). Written only by `customer_confirm_adult`; the customer reads their own, an admin Owner or Support reads and
 * clears one (audited by the service); retention removes it after 12 months (`ageRefusals`), erasure at once.
 */
export const ageRefusals = pgTable(
  "age_refusals",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    refusedAt: tz().defaultNow().notNull(),
  },
  (t) => [index("age_refusals_refused_idx").on(t.refusedAt)],
);
