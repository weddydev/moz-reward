import "server-only";
import { mintAdminScope } from "@/server/authz/scope";
import { transaction } from "@/server/repos/_base";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { decideItem, openOnSight } from "@/server/services/moderation";
import { makeAdmin, makeUser } from "./factories";

/**
 * P4-04 step E test hook (`/api/test/moderation-decide`): a fresh admin Moderator opens a listing on sight and decides
 * it through the real service (definer, snapshot, strike, suspension, audit, notices job), so the seller's screens
 * (My listings' removal line, the appeal page, the suspension notice) can be driven before the queue's UI exists.
 */
export async function moderateListing(input: {
  listingId: string;
  action: "remove" | "warn" | "suspend";
  reason: string;
}): Promise<{ actionId: string; suspended: boolean }> {
  const user = await makeUser();
  await makeAdmin(user.id, "moderator");
  const scope = mintAdminScope({ userId: user.id, role: "moderator" });
  const after: (() => unknown)[] = [];
  // admin-scope: a moderator's decision write through the definers (as the admin action runs it), not a cross-shop read.
  const out = await transaction(scope, async (tx) => {
    const { itemId } = await openOnSight(
      scope,
      { kind: "listing", listingId: input.listingId },
      { tx, ip: "local" },
    );
    return decideItem(
      scope,
      { itemId, action: input.action, reason: input.reason, expectedVersion: 1 },
      { tx, ip: "local", afterCommit: (fn) => after.push(fn), bumpFeed: () => bumpMarketFeed() },
    );
  });
  for (const fn of after) await fn();
  return out;
}
