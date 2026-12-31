import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AdminScope, AuthScope, Scope } from "@/server/authz/scope";

/** Flag reads never need an admin scope (C-34: admin reads go through adminRead). */
type FlagReadScope = Exclude<Scope, AdminScope>;
import type { Transaction } from "@/server/db/client";
import { featureFlags } from "@/server/db/schema";
import { withScope } from "./_base";
import { settingVersionOf } from "./content-settings";

const VERSION = settingVersionOf(featureFlags.updatedAt);
export type StoredFlag = { enabled: boolean; version: string };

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

/** One flag's stored value, when it was last set and by whom (the review sign-in's switch runs out, W7). */
export async function findFlagSetting(
  scope: FlagReadScope,
  key: string,
): Promise<(StoredFlag & { updatedAt: Date; updatedBy: string | null }) | undefined> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        enabled: featureFlags.enabled,
        updatedAt: featureFlags.updatedAt,
        updatedBy: featureFlags.updatedBy,
        version: VERSION,
      })
      .from(featureFlags)
      .where(eq(featureFlags.key, key)),
  );
  return row;
}

/** Some flags' stored values with their versions; a flag with no row is absent. */
export async function findFlags(
  scope: FlagReadScope,
  keys: readonly string[],
): Promise<Map<string, StoredFlag>> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ key: featureFlags.key, enabled: featureFlags.enabled, version: VERSION })
      .from(featureFlags)
      .where(inArray(featureFlags.key, [...keys])),
  );
  return new Map(rows.map((r) => [r.key, { enabled: r.enabled, version: r.version }]));
}

/**
 * One flag's row locked for a change (`FOR UPDATE`), or undefined when there is none yet.
 * admin-scope: a global switch (no shop rows), read by the change that is audited in the same transaction.
 */
export async function lockFlag(
  scope: AdminScope,
  key: string,
  tx: Transaction,
): Promise<StoredFlag | undefined> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ enabled: featureFlags.enabled, version: VERSION })
        .from(featureFlags)
        .where(eq(featureFlags.key, key))
        .for("update"),
    tx,
  );
  return row;
}

/**
 * Only an admin scope may change a flag; the caller records the audit entry in the same transaction. Answers the new
 * version; with `onlyNew`, undefined when someone else created the row meanwhile (nothing is written).
 * admin-scope: a write of a global switch (no shop rows), audited by the calling action.
 */
export async function upsertFlag(
  scope: AdminScope,
  input: { key: string; enabled: boolean; description: string },
  tx?: Transaction,
  onlyNew = false,
): Promise<string | undefined> {
  const [row] = await withScope(
    scope,
    (q) => {
      const insert = q.insert(featureFlags).values({ ...input, updatedBy: scope.userId });
      return (
        onlyNew
          ? insert.onConflictDoNothing({ target: featureFlags.key })
          : insert.onConflictDoUpdate({
              target: featureFlags.key,
              set: { enabled: input.enabled, updatedBy: scope.userId },
            })
      ).returning({ version: VERSION });
    },
    tx,
  );
  return row?.version;
}

/**
 * W7 (C-327, A6): the identity layer turns `review_access` off, only as it was set at `setAt` (an admin owner's later
 * change stays). RLS lets moz_auth write nothing else here: this row, off, in nobody's name (0168).
 */
export async function stopReviewAccess(
  scope: AuthScope,
  setAt: Date,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(featureFlags)
        .set({ enabled: false, updatedBy: null })
        .where(
          and(
            eq(featureFlags.key, "review_access"),
            eq(featureFlags.enabled, true),
            // The driver's dates hold milliseconds, the column microseconds.
            sql`date_trunc('milliseconds', ${featureFlags.updatedAt}) = ${setAt.toISOString()}::timestamptz`,
          ),
        )
        .returning({ key: featureFlags.key }),
    tx,
  );
  return rows.length > 0;
}
