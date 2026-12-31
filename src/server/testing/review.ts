import "server-only";
import { sql } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";

/**
 * Re-creates the review account's fixed rows as migration 0168 does (W7 part 1), through the same SQL function:
 * test databases are emptied between files (`truncateAll`), which removes the migration's rows.
 */
export async function ensureReviewAccount(): Promise<void> {
  await db().execute(sql`SELECT public.review_account_ensure()`);
}
