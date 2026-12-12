import "server-only";
import type { OwnActionView } from "@/features/moderation/view";
import type { CustomerScope } from "@/server/authz/scope";
import { readOwnActions, readOwnSuspension } from "@/server/repos/moderation";

/**
 * The seller's own moderation record (P4-04 step E, plan §4.3): the actions taken against them with their reason and
 * appeal state (`moderation_own_actions`: never who decided or who reported), and their marketplace suspension. Read by
 * My listings (a removal's reason and appeal), the Sell page (the suspension notice) and the appeal page.
 */

export type OwnSuspension = {
  /** The action that suspended them (a manual suspension, or the strike that made 3): its appeal page. */
  actionId: string;
  automatic: boolean;
  since: string;
};

export type OwnModeration = { actions: OwnActionView[]; suspension: OwnSuspension | null };

export async function loadOwnModeration(scope: CustomerScope): Promise<OwnModeration> {
  const [actions, suspension] = await Promise.all([
    readOwnActions(scope),
    readOwnSuspension(scope),
  ]);
  return {
    actions: actions.map((a) => ({
      actionId: a.actionId,
      itemKind: a.itemKind,
      targetId: a.targetId,
      action: a.action,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
      appealStatus: a.appealStatus,
      appealUntil: a.appealUntil.toISOString(),
      appealReason: a.appealReason,
    })),
    suspension: suspension
      ? {
          actionId: suspension.actionId,
          automatic: suspension.automatic,
          since: suspension.suspendedAt.toISOString(),
        }
      : null,
  };
}

/** One of the caller's actions by id (the appeal page); null when it isn't theirs or doesn't exist. */
export async function loadOwnAction(
  scope: CustomerScope,
  actionId: string,
): Promise<OwnActionView | null> {
  const { actions } = await loadOwnModeration(scope);
  return actions.find((a) => a.actionId === actionId) ?? null;
}

/** The latest removal of each of the caller's listings (My listings shows its reason and appeal). */
export function removalsByListing(actions: readonly OwnActionView[]): Map<string, OwnActionView> {
  const out = new Map<string, OwnActionView>();
  // Newest first from the definer: the first removal seen for a listing is its latest.
  for (const a of actions)
    if (a.itemKind === "listing" && a.action === "remove" && !out.has(a.targetId))
      out.set(a.targetId, a);
  return out;
}
