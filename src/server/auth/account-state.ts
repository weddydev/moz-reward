import "server-only";
import { eq } from "drizzle-orm";
import { authScope } from "@/server/authz/scope";
import { users } from "@/server/db/schema";
import { poolFor } from "@/server/repos/_base";

/** Runs before any user scope exists, as `moz_auth` (P0-20), like the privileged-role lookups. */
const IDENTITY = authScope(
  "identity: is this account blocked or erased, before a session is created",
);

/**
 * P2-13: why an account may not get a session, or null when it may. A blocked account (an open admin block) and an
 * erased one are refused at `session.create.before`, so no session row is ever written for them; a missing user is
 * left to Better Auth (it can't create a session for one anyway).
 */
export async function accountSignInBlock(userId: string): Promise<"blocked" | "erased" | null> {
  const [row] = await poolFor(IDENTITY)
    .select({ blockedAt: users.blockedAt, erasedAt: users.erasedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  if (row.erasedAt) return "erased";
  return row.blockedAt ? "blocked" : null;
}
