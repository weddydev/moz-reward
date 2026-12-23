import "server-only";
import { privateOfferReach } from "@/lib/announcements";
import { newId } from "@/lib/id";
import { checkShopOfferWindow, OFFER_MESSAGES } from "@/lib/offers/rules";
import type { CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { marketingAllowed, notifyMarketing } from "@/server/notifications/marketing";
import { transaction } from "@/server/repos/_base";
import { insertPrivateRecipients, lockPrivateOffers } from "@/server/repos/marketing";
import { lockOwnCurrentMembership } from "@/server/repos/memberships";
import { readClaimableOffer } from "@/server/repos/offer-claims";
import { canManageOffers } from "@/server/repos/offers";
import {
  decideOwnPrivateOffer,
  insertPrivateOffer,
  isCurrentMember,
  type PrivateOfferTarget,
  readDelivery,
} from "@/server/repos/private-offers";
import { readShopCountry } from "@/server/repos/shop-settings";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";

/**
 * Private offers (P3-06, PRODUCT §8, §14; plan `docs/phases/P3-06-plan.md` §5). Sending stores the offer and its
 * target and always gives one answer (`privateOfferSent`): who received it would reveal consent, mute and 18+ state. The job picks the
 * recipients. Accept is a claim (`claimOffer`).
 */
export const PRIVATE_OFFER_MESSAGES = {
  accepted: "You've already accepted this offer.",
  gone: "This offer is no longer available.",
  memberMissing: "We couldn't find that member.",
} as const;

export type PrivateOfferInput = {
  title: string;
  description: string;
  terms: string | null;
  endsAt: Date;
  ageRestricted: boolean;
  target: PrivateOfferTarget;
  ip: string;
};

export async function sendPrivateOffer(
  scope: ShopScope,
  input: PrivateOfferInput,
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ offerId: string }> {
  if (!(await canManageOffers(scope, tx)))
    throw new AppError("FORBIDDEN", OFFER_MESSAGES.noPermission);
  await assertPlanAllows(scope, tx, "offer-create", now);
  const window = checkShopOfferWindow({ start: "now", end: input.endsAt, now });
  if (!window.ok)
    throw new AppError("VALIDATION", window.message, { [window.field]: [window.message] });
  const { target, ip, title, description, terms, ageRestricted } = input;
  if ("membershipId" in target && !(await isCurrentMember(scope, target.membershipId, tx)))
    throw new AppError("NOT_FOUND", PRIVATE_OFFER_MESSAGES.memberMissing);
  const id = newId();
  const { startsAt, endsAt } = window;
  await insertPrivateOffer(
    scope,
    { id, title, description, terms, ageRestricted, startsAt, endsAt },
    target,
    tx,
  );
  await writeOutbox(scope, tx, "notifications", "private-offer", { offerId: id });
  await audit(tx, {
    actor: scope,
    action: "offer.private_sent",
    entity: "offer",
    entityId: id,
    meta: { ...target },
    ip,
  });
  return { offerId: id };
}

/** The sender's one answer, on the shop's clock. */
export const privateOfferSent = async (
  scope: ShopScope,
  tx: Transaction,
  now: Date = new Date(),
): Promise<string> => `Sent. ${privateOfferReach(now, await readShopCountry(scope, tx))}`;

/** Members per transaction (one notice call, one realtime hint). */
const PAGE = 100;

/**
 * `notifications:private-offer`: gives the offer to the consenting members of its target, with one notice each. The
 * recipient row makes it once-only, so a retry carries on where it stopped.
 */
export async function deliverPrivateOffer(
  scope: SystemScope,
  input: { offerId: string; shopId: string },
  now: Date = new Date(),
): Promise<{ sent: number }> {
  const delivery = await readDelivery(scope, input, now);
  let sent = 0;
  let after: string | null = null;
  while (delivery) {
    const from: string | null = after;
    const page = await transaction(scope, async (tx) => {
      await lockPrivateOffers(scope, tx, input.shopId);
      if (!(await marketingAllowed(scope, tx, input.shopId, now))) return null;
      const got = await insertPrivateRecipients(scope, tx, delivery, {
        after: from,
        limit: PAGE,
        now,
      });
      await notifyMarketing(
        scope,
        tx,
        got.userIds,
        {
          // P3-07: a suggestion's birthday or win-back offer is its own type (category "rewards").
          type:
            delivery.origin === "birthday"
              ? "birthday_offer"
              : delivery.origin === "winback"
                ? "winback_offer"
                : "private_offer",
          shopId: input.shopId,
          payload: input,
          adultsOnly: delivery.ageRestricted,
        },
        now,
      );
      return got;
    });
    sent += page?.userIds.length ?? 0;
    after = page?.last ?? null;
    if (!after) break;
  }
  return { sent };
}

/** Skip: final, and safe to repeat. An accepted offer can't be skipped. */
export async function skipPrivateOffer(
  scope: CustomerScope,
  offerId: string,
  tx: Transaction,
): Promise<{ skipped: true }> {
  const offer = await readClaimableOffer(scope, offerId, tx);
  const membershipId = offer && (await lockOwnCurrentMembership(scope, offer.shopId, tx));
  const before =
    membershipId && (await decideOwnPrivateOffer(scope, { offerId, membershipId }, "skipped", tx));
  if (!before) throw new AppError("NOT_FOUND", PRIVATE_OFFER_MESSAGES.gone);
  if (before === "accepted") throw new AppError("CONFLICT", PRIVATE_OFFER_MESSAGES.accepted);
  return { skipped: true };
}
