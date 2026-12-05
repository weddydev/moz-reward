import "server-only";
import { eq, sql } from "drizzle-orm";
import type { AwardCap } from "@/lib/award-cap";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import { withScope } from "./_base";

/** `content_settings` key of the platform cap per award (0029: the admin owner alone writes it, RLS). */
const KEY = "award_cap";
const DESCRIPTION = "Platform cap per award: most one approval may carry, in pence spent and gold";

/**
 * The cap in force, by the database's own rule (`award_cap()`: missing or invalid = £500 / 500 gold), and whether a
 * value is stored at all. admin-scope: global configuration (no shop rows), readable by every role.
 */
export async function readAwardCapSetting(
  scope: AdminScope,
  tx: Transaction,
): Promise<AwardCap & { stored: boolean }> {
  return withScope(
    scope,
    async (q) => {
      const [cap] = await q.execute<AwardCap>(sql`SELECT pence, gold FROM award_cap()`);
      const [row] = await q
        .select({ key: contentSettings.key })
        .from(contentSettings)
        .where(eq(contentSettings.key, KEY));
      if (!cap) throw new Error("readAwardCapSetting: award_cap() returned no row");
      return { pence: cap.pence, gold: cap.gold, stored: row !== undefined };
    },
    tx,
  );
}

/**
 * Stores the cap (row locked first) and returns the cap that was in force before, for the audit row. RLS refuses
 * every role but the admin owner (0029) and the trigger refuses a value `award_cap()` wouldn't use (0087).
 * admin-scope: a write of a global setting (no shop rows), audited by the calling service in the same transaction.
 */
export async function upsertAwardCap(
  scope: AdminScope,
  cap: AwardCap,
  tx: Transaction,
): Promise<AwardCap> {
  return withScope(
    scope,
    async (q) => {
      await q
        .select({ key: contentSettings.key })
        .from(contentSettings)
        .where(eq(contentSettings.key, KEY))
        .for("update");
      const [before] = await q.execute<AwardCap>(sql`SELECT pence, gold FROM award_cap()`);
      const value = { pence: cap.pence, gold: cap.gold };
      await q
        .insert(contentSettings)
        .values({ key: KEY, value, description: DESCRIPTION, updatedBy: scope.userId })
        .onConflictDoUpdate({
          target: contentSettings.key,
          set: { value, updatedBy: scope.userId },
        });
      if (!before) throw new Error("upsertAwardCap: award_cap() returned no row");
      return { pence: before.pence, gold: before.gold };
    },
    tx,
  );
}
