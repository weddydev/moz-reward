import "server-only";
import type { AdminOwnerAlert } from "@/lib/admin-team";
import type { AdminScope, AuthScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { readOtherOwnerIds } from "@/server/repos/admin-team";

/**
 * Tells every other active admin owner of a change (P2-15 design check, MEDIUM 9), in the change's own transaction: one
 * job per owner, holding their id. So the owners of that moment hear of it, one removed right after included, and an
 * address that keeps failing repeats nobody else's mail. `except`: who did it, and who it is about when they have a
 * notice of their own.
 */
// admin-scope: queues the alerts about the caller's own audited change
export async function queueOwnerAlerts(
  scope: AdminScope,
  tx: Transaction,
  event: AdminOwnerAlert,
  except: readonly string[],
): Promise<void> {
  for (const ownerId of await othersToTell(scope, tx, event, except)) {
    await writeOutbox(scope, tx, "email", "admin-owner-notice", { event, ownerId });
  }
}

/** The same for an admin's password, changed with a mailed link: the identity layer writes system jobs only. */
export async function queuePasswordOwnerAlerts(
  scope: AuthScope,
  tx: Transaction,
  userId: string,
): Promise<void> {
  for (const ownerId of await othersToTell(scope, tx, "password_reset", [userId])) {
    await writeOutbox(scope, tx, "email", "password-changed-owner-notice", { ownerId });
  }
}

async function othersToTell(
  scope: AdminScope | AuthScope,
  tx: Transaction,
  event: AdminOwnerAlert,
  except: readonly string[],
): Promise<string[]> {
  const owners = await readOtherOwnerIds(scope, except, tx);
  if (owners.length === 0) {
    log().warn({ event }, "admin owner alert: no other active owner to tell");
  }
  return owners;
}
