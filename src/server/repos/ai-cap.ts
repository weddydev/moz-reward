import "server-only";
import { eq } from "drizzle-orm";
import type { AdminScope, Scope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import { withScope } from "./_base";

/** `content_settings` key of the AI daily cap; the database lets only the admin owner write it (RLS). */
const KEY = "ai_daily_cap_pence";
const DESCRIPTION = "AI review help: most it may spend in a day, in pence";

/** The raw stored value (`parseAiCap` reads it); undefined when none is stored. */
export async function findAiCap(
  scope: Exclude<Scope, AdminScope>,
  tx?: Transaction,
): Promise<unknown> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ value: contentSettings.value })
        .from(contentSettings)
        .where(eq(contentSettings.key, KEY)),
    tx,
  );
  return row?.value;
}

/**
 * Stores the cap and returns the value it replaces, for the audit row.
 * admin-scope: a write of a global setting (no shop rows), audited by the calling action.
 */
export async function upsertAiCap(
  scope: AdminScope,
  pence: number,
  tx: Transaction,
): Promise<unknown> {
  return withScope(
    scope,
    async (q) => {
      const [old] = await q
        .select({ value: contentSettings.value })
        .from(contentSettings)
        .where(eq(contentSettings.key, KEY))
        .for("update");
      await q
        .insert(contentSettings)
        .values({ key: KEY, value: pence, description: DESCRIPTION, updatedBy: scope.userId })
        .onConflictDoUpdate({
          target: contentSettings.key,
          set: { value: pence, updatedBy: scope.userId },
        });
      return old?.value;
    },
    tx,
  );
}

/**
 * Stores the cap only when there is none.
 * admin-scope: a write of a global setting (no shop rows), part of the audited flag change.
 */
export async function insertAiCapIfMissing(
  scope: AdminScope,
  pence: number,
  tx?: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .insert(contentSettings)
        .values({ key: KEY, value: pence, description: DESCRIPTION, updatedBy: scope.userId })
        .onConflictDoNothing({ target: contentSettings.key }),
    tx,
  );
}
