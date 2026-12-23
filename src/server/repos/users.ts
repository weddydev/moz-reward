import "server-only";
import { eq } from "drizzle-orm";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { poolFor, withScope } from "./_base";

/**
 * Users read by background jobs (P0-18). System scope only: the job acts for no signed-in user, and the
 * scope (plus, from P0-20, the worker role under RLS) is what lets it read the row.
 */
export async function userEmailById(
  scope: SystemScope,
  userId: string,
  tx?: Transaction,
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1),
    tx,
  );
  return row?.email ?? null;
}

/** The first word of the user's name (an invite's "Sam invited you"), or null when there is none. */
export async function readUserFirstName(
  scope: SystemScope,
  userId: string,
): Promise<string | null> {
  const [row] = await poolFor(scope)
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const first = row?.name.trim().split(/\s+/)[0];
  return first ? first : null;
}
