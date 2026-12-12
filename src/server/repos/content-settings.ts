import "server-only";
import { type AnyColumn, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { AdminScope, Scope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { contentSettings } from "@/server/db/schema";
import { withScope } from "./_base";

/** Content settings are global configuration: any non-admin scope (or the system) reads them (RLS `USING (true)`). */
type ContentReadScope = Exclude<Scope, AdminScope>;

/** The stored value of one key (unparsed: the service validates it against the key's schema), or undefined. */
export async function findContentSetting(scope: ContentReadScope, key: string): Promise<unknown> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ value: contentSettings.value })
      .from(contentSettings)
      .where(eq(contentSettings.key, key)),
  );
  return row?.value;
}

/** A row's version: `updated_at` to the microsecond in UTC (`SETTING_VERSION`), compared as text by the editor. */
export const settingVersionOf = (updatedAt: AnyColumn): SQL<string> =>
  sql<string>`to_char(${updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const VERSION = settingVersionOf(contentSettings.updatedAt);

export type EditableSettingRow = { stored: unknown; version: string };

/**
 * The editor's view of some keys: each stored value (unparsed) and its version; a key with no row is absent.
 * admin-scope: global configuration (no shop rows), read by the content settings editor (owner, moderator).
 */
export async function readSettingsForEdit(
  scope: AdminScope,
  keys: readonly string[],
): Promise<Map<string, EditableSettingRow>> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ key: contentSettings.key, stored: contentSettings.value, version: VERSION })
      .from(contentSettings)
      .where(inArray(contentSettings.key, [...keys])),
  );
  return new Map(rows.map((r) => [r.key, { stored: r.stored, version: r.version }]));
}

/**
 * One key's row locked for a save (`FOR UPDATE`), or undefined when there is none yet (RLS: owner and moderator write
 * content keys, 0011/0029/0090).
 */
// admin-scope: a global setting's row (no shop data), locked by the editor's save
export async function lockSettingForEdit(
  scope: AdminScope,
  key: string,
  tx: Transaction,
): Promise<EditableSettingRow | undefined> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ stored: contentSettings.value, version: VERSION })
        .from(contentSettings)
        .where(eq(contentSettings.key, key))
        .for("update"),
    tx,
  );
  return row;
}

/**
 * Writes a key's new value and returns the new version. `existed: false` inserts the row; when another save created
 * it meanwhile, nothing is written and undefined comes back (the caller's base is stale). admin-scope: an audited
 * write of one global setting, in the calling service's transaction.
 */
export async function writeSettingForEdit(
  scope: AdminScope,
  row: { key: string; value: unknown; description: string; existed: boolean },
  tx: Transaction,
): Promise<string | undefined> {
  return withScope(
    scope,
    async (q) => {
      if (row.existed) {
        const [updated] = await q
          .update(contentSettings)
          .set({ value: row.value, updatedBy: scope.userId })
          .where(eq(contentSettings.key, row.key))
          .returning({ version: VERSION });
        return updated?.version;
      }
      const [inserted] = await q
        .insert(contentSettings)
        .values({
          key: row.key,
          value: row.value,
          description: row.description,
          updatedBy: scope.userId,
        })
        .onConflictDoNothing({ target: contentSettings.key })
        .returning({ version: VERSION });
      return inserted?.version;
    },
    tx,
  );
}

/**
 * How many pending or live listings use each slug (the category editor, P4-09 SHOULD 12): counts only, through the
 * `listing_category_in_use` definer, which refuses every role but an admin owner or moderator, more than 30 slugs and
 * a malformed slug. admin-scope: counts per category, no listing or person is read.
 */
export async function categoryUseCounts(
  scope: AdminScope,
  slugs: readonly string[],
  tx?: Transaction,
): Promise<Map<string, number>> {
  if (slugs.length === 0) return new Map();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ slug: string; n: number }>(
        sql`SELECT slug, n FROM listing_category_in_use(${sql.param([...slugs])}::text[])`,
      ),
    tx,
  );
  return new Map(rows.map((r) => [r.slug, r.n]));
}
