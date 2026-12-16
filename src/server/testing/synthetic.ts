import "server-only";
import { sql } from "drizzle-orm";
import { SYNTHETIC_EMAIL, SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import { testOwnerDb as db } from "@/server/db/client";

/**
 * Re-creates the synthetic checks' account as migration 0144 does (P5-12 step D): test databases are emptied between
 * files (`truncateAll`), which removes the migration's row.
 */
export async function ensureSyntheticAccount(): Promise<void> {
  await db().execute(sql`
    INSERT INTO users (id, name, email, email_verified)
    VALUES (${SYNTHETIC_USER_ID}::uuid, 'Synthetic check', ${SYNTHETIC_EMAIL}, true)
    ON CONFLICT (id) DO NOTHING`);
}
