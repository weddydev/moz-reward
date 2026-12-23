import "server-only";
import { newId } from "@/lib/id";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import {
  blockMovedTeam,
  MOVED_BLOCK_REASON,
  readMembersElsewhere,
  readMoveSource,
  readSignInStates,
  readTeamOf,
  recordSignInRun,
  type SignInState,
} from "@/server/repos/shop-move";
import { blockCustomer } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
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

/** Why an account stays open. `excluded`: they said no to the move, and are on a moved shop's team. */
export type OpenState = Exclude<SignInState, "closed"> | "excluded";
type Account = { readonly id: string; readonly state: OpenState | "closed" };
/** What the tool can't or won't close: only a human's yes (`--accept`) settles these. */
const HUMAN_CALL: ReadonlySet<Account["state"]> = new Set(["other_shop", "excluded", "admin"]);

/**
 * The listed people and everyone on the moved shops' teams: leavers, and whoever joined after the export, too. Someone
 * off the list has no account on production, so if they are a customer of a shop that didn't move, that is a human's
 * call as well (`other_shop`).
 */
async function accountsOf(scope: SystemScope, list: MovedList): Promise<Account[]> {
  const team = await readTeamOf(scope, list.shops);
  const listed = new Set(list.people.map((p) => p.id));
  const states = await readSignInStates(scope, [...new Set([...listed, ...team])]);
  const elsewhere = await readMembersElsewhere(
    scope,
    team.filter((id) => !listed.has(id)),
    list.shops,
  );
  const excluded = new Set(list.excluded);
  const stateOf = (id: string, state: SignInState): Account["state"] => {
    if (state === "closed") return state;
    // The database would close an objector's team account: only this keeps the tool from asking it to.
    if (excluded.has(id)) return "excluded";
    return state === "team" && elsewhere.has(id) ? "other_shop" : state;
  };
  return [...states].map(([id, state]) => ({ id, state: stateOf(id, state) }));
}

/** Read-only: how many can still sign in on staging, the moved shops' whole team and admins included. */
export async function countOpenSignIns(
  scope: SystemScope,
  list: MovedList,
): Promise<{ open: number; of: number }> {
  const accounts = await accountsOf(scope, list);
  return { open: accounts.filter((a) => a.state !== "closed").length, of: accounts.length };
}

/** `--accept` named someone it isn't for. Nothing was written. */
export class NotAcceptableError extends Error {
  constructor(readonly ids: readonly string[]) {
    super("--accept is only for accounts this command leaves open");
    this.name = "NotAcceptableError";
  }
}

export type SignInReport = {
  readonly accounts: number;
  readonly blocked: number;
  /** A dry run: how many a real one would block. */
  readonly closable: number;
  /** Who said no to the move and isn't on these teams: their sign-in isn't this command's business. */
  readonly objectors: number;
  /** Who can still sign in, and why; `accepted`: on a human's yes. */
  readonly stillOpen: readonly {
    readonly id: string;
    readonly state: OpenState;
    readonly accepted: boolean;
  }[];
};

/**
 * Closes one moved shop's owner or staff account (`admin_block_moved_team`, C-323), with its `customer.block` audit row in
 * the same transaction. Only for `closeSignIn`: an admin's own block keeps refusing teams (P4-09).
 */
async function blockTeamAccount(admin: AdminScope, userId: string): Promise<void> {
  // admin-scope: the definer blocks this one account only; no shop row is read here
  const blocked = await transaction(admin, async (tx) => {
    const blockId = newId();
    const outcome = await blockMovedTeam(admin, tx, { id: blockId, userId });
    switch (outcome) {
      case "blocked":
        await audit(tx, {
          actor: admin,
          action: "customer.block",
          entity: "user",
          entityId: userId,
          meta: { blockId, team: true, reasonLength: MOVED_BLOCK_REASON.length },
          ip: "",
        });
        return true;
      // Changed since the look above: the second look says how.
      case "missing":
      case "erased":
      case "admin":
      case "not_team":
      case "other_shop":
      case "already":
        return false;
      default: {
        const unhandled: never = outcome;
        throw new Error(`blockTeamAccount: unhandled outcome ${String(unhandled)}`);
      }
    }
  });
  if (blocked) await bumpMarketFeed();
}

/**
 * Closes the moved people's staging accounts, one transaction and one `customer.block` audit row each, in the name of the
 * admin who runs the move: a customer through the admin's own block (`admin_block_user`), the moved shops' team through
 * `admin_block_moved_team`. Admins, people who also work at a shop that didn't move and people who said no to the move
 * are reported, never worked around; `accept` records a human's yes for one of those. A second run takes up where one
 * stopped. The run's own audit row comes before the first block, so one that is cut off is on record too; a second one
 * says how it ended.
 */
export async function closeSignIn(
  scope: SystemScope,
  // admin-scope: the audited block of the accounts the list and the moved shops' teams name, one by one
  admin: AdminScope,
  list: MovedList,
  /** Who runs it, by their login on the host; null: a dry run. */
  operator: string | null,
  accept: readonly string[] = [],
): Promise<SignInReport> {
  const before = await accountsOf(scope, list);
  const may = new Set(before.filter((a) => HUMAN_CALL.has(a.state)).map((a) => a.id));
  const wrong = accept.filter((id) => !may.has(id));
  if (wrong.length > 0) throw new NotAcceptableError(wrong);
  const closable = before.filter((a) => a.state === "open" || a.state === "team");
  let after = before;
  const listed = list.people.length;
  const people = new Set(list.people.map((p) => p.id));
  const offList = before.filter((a) => !people.has(a.id)).length;
  const run = { adminId: admin.userId, operator: operator ?? "", listed, offList };
  if (operator !== null) {
    await recordSignInRun(scope, { ...run, step: "start", open: closable.length });
    for (const { id: userId, state } of closable) {
      if (state === "team") {
        await blockTeamAccount(admin, userId);
        continue;
      }
      try {
        await blockCustomer(admin, { userId, reason: MOVED_BLOCK_REASON, ip: "" });
      } catch (e) {
        // Blocked, erased or on a team since the look above: the second look says which.
        if (!isAppError(e) || (e.code !== "CONFLICT" && e.code !== "NOT_FOUND")) throw e;
      }
    }
    after = await accountsOf(scope, list);
  }
  const yes = new Set(accept);
  const stillOpen = after.flatMap(({ id, state }) =>
    state === "closed" ? [] : [{ id, state, accepted: yes.has(id) && HUMAN_CALL.has(state) }],
  );
  const closed = new Set(after.filter((a) => a.state === "closed").map((a) => a.id));
  const blocked = closable.filter((a) => closed.has(a.id)).length;
  if (operator !== null)
    await recordSignInRun(scope, {
      ...run,
      step: "end",
      blocked,
      stillOpen: stillOpen.length,
      accepted: stillOpen.filter((s) => s.accepted).map(({ id, state }) => ({ id, state })),
    });
  const onTeam = new Set(after.map((a) => a.id));
  const objectors = list.excluded.filter((id) => !onTeam.has(id)).length;
  return { accounts: after.length, blocked, closable: closable.length, objectors, stillOpen };
}
