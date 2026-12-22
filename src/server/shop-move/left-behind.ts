import "server-only";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import {
  MOVED_BLOCK_REASON,
  readMoveSource,
  readSignInStates,
  recordSignInClosed,
  type SignInState,
} from "@/server/repos/shop-move";
import { blockCustomer } from "@/server/services/admin-customers";
import { type ChangeKind, changesSince, type MovedList } from "./moved-list";

/**
 * TEMPORARY (T-34, removed after P6-01). What still happens to staging's copy after an export (fu-B-p601tool step C;
 * plan §8 [2]): who used a right there, and closing the moved people's sign-in.
 */
export type Change = { readonly id: string; readonly kinds: readonly ChangeKind[] };

/** Read-only: whose rights or choices on staging differ from the list the export left. */
export async function reconcileMoved(
  scope: SystemScope,
  key: Buffer,
  list: MovedList,
): Promise<Change[]> {
  const now = await readMoveSource(scope, async (source) => {
    const rights = await source.rights(
      list.shops,
      list.people.map((p) => p.id),
    );
    return new Map(rights.map((r) => [r.id, r]));
  });
  return list.people.flatMap((person) => {
    const kinds = changesSince(key, person, now.get(person.id));
    return kinds.length > 0 ? [{ id: person.id, kinds }] : [];
  });
}

export type SignInReport = {
  readonly listed: number;
  readonly blocked: number;
  /** Who can still sign in, and why. */
  readonly stillOpen: readonly {
    readonly id: string;
    readonly state: Exclude<SignInState, "closed">;
  }[];
};

/**
 * Blocks the moved people's staging accounts through the admin's own block (`admin_block_user`), one transaction and
 * one `customer.block` audit row each, in the name of the admin who runs the move. That block refuses anyone on a
 * shop's team and any admin (P4-09): they are reported, never worked around. A second run takes up where one stopped.
 */
export async function closeSignIn(
  scope: SystemScope,
  // admin-scope: the audited block of the accounts the list names, one by one
  admin: AdminScope,
  list: MovedList,
  commit: boolean,
): Promise<SignInReport> {
  const ids = list.people.map((p) => p.id);
  const before = await readSignInStates(scope, ids);
  let after = before;
  if (commit) {
    for (const [userId, state] of before) {
      if (state !== "open") continue;
      try {
        await blockCustomer(admin, { userId, reason: MOVED_BLOCK_REASON, ip: "" });
      } catch (e) {
        // Blocked, erased or on a team since the look above: the second look says which.
        if (!isAppError(e) || (e.code !== "CONFLICT" && e.code !== "NOT_FOUND")) throw e;
      }
    }
    after = await readSignInStates(scope, ids);
  }
  const stillOpen = [...after].flatMap(([id, state]) =>
    state === "closed" ? [] : [{ id, state }],
  );
  const blocked = [...before].filter(
    ([id, s]) => s === "open" && after.get(id) === "closed",
  ).length;
  if (commit)
    await recordSignInClosed(scope, {
      adminId: admin.userId,
      listed: ids.length,
      blocked,
      stillOpen: stillOpen.length,
    });
  return { listed: ids.length, blocked, stillOpen };
}
