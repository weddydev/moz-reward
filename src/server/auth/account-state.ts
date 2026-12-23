import "server-only";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { authScope } from "@/server/authz/scope";
import { dataRequests, users } from "@/server/db/schema";
import { poolFor } from "@/server/repos/_base";

/** Runs before any user scope exists, as `moz_auth` (P0-20), like the privileged-role lookups. */
const IDENTITY = authScope(
  "identity: is this account blocked or erased, before a session is created",
);

/**
 * P2-13: why an account may not get a session, or null when it may. A blocked account (an open admin block) and an
 * erased one are refused at `session.create.before`, so no session row is ever written for them; a missing user is
 * left to Better Auth (it can't create a session for one anyway). P5-01 (plan §2 [4]): `deleting` while the
 * customer's own deletion is pending: a request they opened, or an admin's that they confirmed (moz_auth reads only
 * those rows, migrations 0139 and 0149). An admin's request they haven't confirmed doesn't lock the person out.
 */
export async function accountSignInBlock(
  userId: string,
): Promise<"blocked" | "erased" | "deleting" | null> {
  const pool = poolFor(IDENTITY);
  const [row] = await pool
    .select({ blockedAt: users.blockedAt, erasedAt: users.erasedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  if (row.erasedAt) return "erased";
  if (row.blockedAt) return "blocked";
  const [deleting] = await pool
    .select({ userId: dataRequests.userId })
    .from(dataRequests)
    .where(
      and(
        eq(dataRequests.userId, userId),
        eq(dataRequests.kind, "deletion"),
        or(eq(dataRequests.source, "self"), isNotNull(dataRequests.selfConfirmedAt)),
        eq(dataRequests.status, "pending"),
      ),
    )
    .limit(1);
  return deleting ? "deleting" : null;
}
