import "server-only";
import { eq } from "drizzle-orm";
import type { AdminScope, Scope } from "@/server/authz/scope";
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
