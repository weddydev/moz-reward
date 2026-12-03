import "server-only";
/**
 * Audit rows for E2E (P2-12): how many rows of one action an actor has written, so a spec can prove one page
 * view under view-as writes exactly one `view_as.page` row (the layout and the page share it).
 */
import { and, count, eq } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs } from "@/server/db/schema";

export async function countAuditRows(action: string, actorId: string): Promise<number> {
  const [row] = await db()
    .select({ n: count() })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.actorId, actorId)));
  return row?.n ?? 0;
}
