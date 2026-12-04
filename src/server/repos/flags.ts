import "server-only";
import { and, eq } from "drizzle-orm";
import type { AdminScope, Scope, SystemScope } from "@/server/authz/scope";

/** Flag reads never need an admin scope (C-34: admin reads go through adminRead). */
type FlagReadScope = Exclude<Scope, AdminScope>;
import type { Transaction } from "@/server/db/client";
import { featureFlags } from "@/server/db/schema";
import { withScope } from "./_base";

/** Feature flags are global configuration: anyone authorised (or the system) may read them. */
export async function findFlagEnabled(
  scope: FlagReadScope,
  key: string,
): Promise<boolean | undefined> {
  const [row] = await withScope(scope, (q) =>
    q.select({ enabled: featureFlags.enabled }).from(featureFlags).where(eq(featureFlags.key, key)),
  );
  return row?.enabled;
}

/**
 * Only an admin scope may change a flag; the caller records the audit entry in the same transaction.
 * admin-scope: a write of a global switch (no shop rows), audited by the calling action.
 */
export async function upsertFlag(
  scope: AdminScope,
  input: { key: string; enabled: boolean; description: string },
  tx?: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .insert(featureFlags)
        .values({ ...input, updatedBy: scope.userId })
        .onConflictDoUpdate({
          target: featureFlags.key,
          set: { enabled: input.enabled, updatedBy: scope.userId },
        }),
    tx,
  );
}

/** The worker switches a flag off; false when it already was. The caller writes the audit row in `tx`. */
export async function switchFlagOff(
  scope: SystemScope,
  key: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(featureFlags)
        .set({ enabled: false, updatedBy: null })
        .where(and(eq(featureFlags.key, key), eq(featureFlags.enabled, true)))
        .returning({ key: featureFlags.key }),
    tx,
  );
  return rows.length > 0;
}
