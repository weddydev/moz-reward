import "server-only";
import { normaliseMemberId, withUniqueCode } from "@/lib/codes";
import { REMOVE_REASON } from "@/lib/offers/claims";
import { planAllows } from "@/lib/plan-state";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope, CustomerScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { notify } from "@/server/notifications/notify";
import { publishRealtime } from "@/server/realtime/publish";
import { adminRead, transaction } from "@/server/repos/_base";
import { activeOwnerIds } from "@/server/repos/admin-shops";
import { lockOwnAccount, lockOwnCurrentMembership } from "@/server/repos/memberships";
import {
  type ClaimableOffer,
  confirmClaimCode,
  countLiveClaimCodes,
  insertOwnClaim,
  insertOwnClaimCode,
  listLiveOffers,
  type LiveOfferRow,
  lockClaimCode,
  lockClaimOffer,
  readClaimableOffer,
  readOwnClaim,
  readSoldOut,
  removeOfferRow,
  teamMembership,
  voidOwnClaimCode,
} from "@/server/repos/offer-claims";
import { decideOwnPrivateOffer } from "@/server/repos/private-offers";
import {
  claimCodeHash,
  generateRedeemCode,
  normaliseRedeemCode,
} from "@/server/security/redeem-code";
import { audit } from "@/server/services/audit";
import { escapeLike } from "@/server/services/customer-search";
import { assertPlanAllows } from "@/server/services/plan-guard";
import { guardedConfirm } from "@/server/services/redeem-attempts";

/**
 * Offer claims (P3-06; PRODUCT §8; plan `docs/phases/P3-06-plan.md` §2, §4). A claim is permanent; its code is shown
 * once and can be replaced. The team confirms it member first, then code. Every rule is also a database wall (0068).
 */
export const CLAIM_MESSAGES = {
  gone: "This offer is no longer available.",
  expired: "This offer has expired.",
  notStarted: "This offer hasn't started yet.",
  joinFirst: (shop: string) => `Join ${shop} to claim this offer.`,
  left: "You've left this shop. Rejoin it to use your claim.",
  erased: "Your account is being deleted, so no new code can be made.",
  shopPaused: "This shop isn't taking claims at the moment.",
  alreadyClaimed: "You've already claimed this offer.",
  allClaimed: "All claimed. This offer has run out.",
  notForYou: "This offer isn't available to you.",
  tooManyCodes: "You have 10 claimed offers ready at this shop. Use one before claiming another.",
  skipped: "You skipped this offer.",
  claimMissing: "We couldn't find that claim.",
  alreadyConfirmed: "Already confirmed.",
  notRecognised: "Code not recognised. Check the member ID and code with the customer.",
  replaced: "This code was replaced by a newer one. Ask the customer for the code on their screen.",
  ownClaim: "You can't confirm your own claim.",
} as const;

/** Who removes a misleading offer (PRODUCT §16). */
export const OFFER_REMOVERS: readonly AdminRole[] = ["owner", "moderator"];
export { REMOVE_REASON };

export type ClaimCodeResult = {
  claimId: string;
  codeId: string;
  code: string;
  shopName: string;
  title: string;
  /** Epoch ms (server clock). */
  expiresAt: number;
  serverNow: number;
};

function assertOpen(offer: ClaimableOffer, now: Date): void {
  if (offer.status !== "live" || !offer.endsAt || offer.endsAt.getTime() <= now.getTime())
    throw new AppError("CONFLICT", CLAIM_MESSAGES.expired);
  if (offer.startsAt && offer.startsAt.getTime() > now.getTime())
    throw new AppError("CONFLICT", CLAIM_MESSAGES.notStarted);
  if (!planAllows("offer-claim", offer.shopStatus))
    throw new AppError("FORBIDDEN", CLAIM_MESSAGES.shopPaused);
}

/** The claim guard's refusals in words (it decides races: stock, two devices, the last second). */
const GUARD_REFUSALS: Readonly<Record<string, readonly ["CONFLICT" | "LIMIT_REACHED", string]>> = {
  offer_claims_limit: ["CONFLICT", CLAIM_MESSAGES.alreadyClaimed],
  offer_claims_stock: ["CONFLICT", CLAIM_MESSAGES.allClaimed],
  offers_stock: ["CONFLICT", CLAIM_MESSAGES.allClaimed],
  offer_claims_open: ["CONFLICT", CLAIM_MESSAGES.expired],
  redemption_codes_claim_cap: ["LIMIT_REACHED", CLAIM_MESSAGES.tooManyCodes],
};

function claimRefusal(err: unknown): unknown {
  const { code, constraint } = pgError(err);
  if (code === PG.INSUFFICIENT_PRIVILEGE)
    return new AppError("FORBIDDEN", CLAIM_MESSAGES.notForYou);
  const refusal = constraint ? GUARD_REFUSALS[constraint] : undefined;
  return refusal ? new AppError(...refusal) : err;
}

async function issueCode(
  scope: CustomerScope,
  claim: { id: string; shopId: string; membershipId: string },
  offer: ClaimableOffer,
  tx: Transaction,
): Promise<ClaimCodeResult> {
  const { code, row } = await withUniqueCode(
    async (c: string) => ({
      code: c,
      row: await insertOwnClaimCode(
        scope,
        {
          shopId: claim.shopId,
          membershipId: claim.membershipId,
          offerClaimId: claim.id,
          codeHash: claimCodeHash(claim.shopId, claim.membershipId, c),
        },
        tx,
      ),
    }),
    generateRedeemCode,
  );
  return {
    claimId: claim.id,
    codeId: row.id,
    code,
    shopName: offer.shopName,
    title: offer.title,
    expiresAt: row.expiresAt.getTime(),
    serverNow: row.serverNow.getTime(),
  };
}

/** Claims an offer for the caller's own membership and returns its first code. Claiming a private offer accepts it. */
export async function claimOffer(
  scope: CustomerScope,
  offerId: string,
  tx: Transaction,
  now: Date = new Date(),
): Promise<ClaimCodeResult> {
  const offer = await readClaimableOffer(scope, offerId, tx);
  if (!offer) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.gone);
  // Lock order everywhere: account → membership → code → offer. Two devices take turns here; an erasure either
  // ends first (refused) or waits and voids this claim's code (P2-16 T, the erasure race).
  if (!(await lockOwnAccount(scope, tx))) throw new AppError("CONFLICT", CLAIM_MESSAGES.erased);
  const membershipId = await lockOwnCurrentMembership(scope, offer.shopId, tx);
  if (!membershipId) throw new AppError("FORBIDDEN", CLAIM_MESSAGES.joinFirst(offer.shopName));
  assertOpen(offer, now);
  if (offer.audience === "private") {
    const before = await decideOwnPrivateOffer(scope, { offerId, membershipId }, "accepted", tx);
    if (!before) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.gone);
    if (before === "skipped") throw new AppError("CONFLICT", CLAIM_MESSAGES.skipped);
  }
  try {
    const row = { offerId: offer.id, shopId: offer.shopId, membershipId };
    const claim = { ...row, id: await insertOwnClaim(scope, row, tx) };
    const result = await issueCode(scope, claim, offer, tx);
    await audit(tx, {
      actor: scope,
      action: "offer.claimed",
      entity: "offer",
      entityId: offer.id,
      meta: { claimId: claim.id, shopId: offer.shopId },
    });
    return result;
  } catch (err) {
    throw claimRefusal(err);
  }
}

export const offerSoldOut = (
  scope: CustomerScope,
  offerId: string,
  tx: Transaction,
): Promise<boolean> => readSoldOut(scope, offerId, tx);

/** "Show code": a new code for the caller's own unused claim; the old one stops working. */
export async function showClaimCode(
  scope: CustomerScope,
  claimId: string,
  tx: Transaction,
  now: Date = new Date(),
): Promise<ClaimCodeResult> {
  const claim = await readOwnClaim(scope, claimId, tx);
  if (!claim) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.claimMissing);
  if (!(await lockOwnAccount(scope, tx))) throw new AppError("CONFLICT", CLAIM_MESSAGES.erased);
  if (!(await lockOwnCurrentMembership(scope, claim.shopId, tx)))
    throw new AppError("FORBIDDEN", CLAIM_MESSAGES.left);
  await voidOwnClaimCode(scope, claim.id, tx);
  // Voiding waited for any confirm holding the old code: read the claim again.
  const fresh = await readOwnClaim(scope, claimId, tx);
  if (fresh?.confirmedAt) throw new AppError("CONFLICT", CLAIM_MESSAGES.alreadyConfirmed);
  if (!fresh?.offer) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.gone);
  assertOpen(fresh.offer, now);
  try {
    const result = await issueCode(scope, fresh, fresh.offer, tx);
    await audit(tx, {
      actor: scope,
      action: "offer.claim_code_created",
      entity: "offer",
      entityId: fresh.offer.id,
      meta: { claimId: fresh.id, shopId: fresh.shopId },
    });
    return result;
  } catch (err) {
    throw claimRefusal(err);
  }
}

/** `ageRestricted`: the offer is 18+ now. True for every customer alike, so it never shows who confirmed their age. */
export type ConfirmClaimResult = { claimId: string; title: string; ageRestricted: boolean };

/**
 * The team confirms a claim: whose it is (member ID from the claim card or the scanner), then the code. It can only
 * match that member's claim codes here, so the guessing guard weighs those alone (plan §2). An unknown member, another
 * shop's member and a wrong code get one answer, and each is charged.
 */
export async function confirmClaim(
  scope: ShopScope,
  input: { memberId: string; code: string },
): Promise<ConfirmClaimResult> {
  const memberId = normaliseMemberId(input.memberId);
  const code = normaliseRedeemCode(input.code);
  const member = memberId ? await teamMembership(scope, memberId) : null;
  const liveCodes = member ? await countLiveClaimCodes(scope, member.membershipId) : 0;
  return guardedConfirm(scope, liveCodes, () => {
    if (!member || !code) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.notRecognised);
    const hash = claimCodeHash(scope.shopId, member.membershipId, code);
    return transaction(scope, (tx) => confirmInTransaction(scope, member, hash, tx));
  });
}

async function confirmInTransaction(
  scope: ShopScope,
  member: { userId: string },
  codeHash: string,
  tx: Transaction,
): Promise<ConfirmClaimResult> {
  const locked = await lockClaimCode(scope, codeHash, tx);
  if (!locked) throw new AppError("NOT_FOUND", CLAIM_MESSAGES.notRecognised);
  if (locked.status === "confirmed")
    throw new AppError("CONFLICT", CLAIM_MESSAGES.alreadyConfirmed);
  if (locked.status === "voided")
    throw new AppError(
      "NOT_FOUND",
      locked.voidReason === "regenerated" ? CLAIM_MESSAGES.replaced : CLAIM_MESSAGES.notRecognised,
    );
  if (member.userId === scope.userId) throw new AppError("FORBIDDEN", CLAIM_MESSAGES.ownClaim);
  const offer = await lockClaimOffer(scope, locked.claimId, tx);
  if (!offer || offer.status === "removed") throw new AppError("CONFLICT", CLAIM_MESSAGES.gone);
  if (!offer.live) throw new AppError("CONFLICT", CLAIM_MESSAGES.expired);
  await assertPlanAllows(scope, tx, "offer-claim");

  await confirmClaimCode(scope, locked, tx);
  await publishRealtime(
    scope,
    tx,
    [
      { kind: "user", id: member.userId },
      { kind: "shop", id: scope.shopId },
    ],
    { type: "redemption_confirmed", data: { shopId: scope.shopId, redemptionId: locked.id } },
  );
  await notify(scope, tx, [member.userId], {
    type: "offer_claim_confirmed",
    shopId: scope.shopId,
    payload: { shopId: scope.shopId, offerId: offer.offerId, claimId: locked.claimId },
  });
  await audit(tx, {
    actor: scope,
    action: "offer.claim_confirmed",
    entity: "offer",
    entityId: offer.offerId,
    meta: { claimId: locked.claimId },
  });
  return { claimId: locked.claimId, title: offer.title, ageRestricted: offer.ageRestricted };
}

/** Live offers shown at once on the moderation page. */
const LIVE_MAX = 50;

/** Running and scheduled offers for an admin who may remove them, newest first; `search`: title, shop name or code. */
export async function readRemovableOffers(
  scope: AdminScope,
  search: string | null,
): Promise<LiveOfferRow[]> {
  if (!OFFER_REMOVERS.includes(scope.role)) throw new AppError("FORBIDDEN");
  return adminRead(scope, { entity: "offer", reason: "offers.live" }, (tx) =>
    listLiveOffers(scope, tx, {
      pattern: search ? `%${escapeLike(search)}%` : null,
      limit: LIVE_MAX,
    }),
  );
}

/**
 * An admin owner or moderator removes a misleading offer (PRODUCT §16). Its claims stop at once (the confirm reads the
 * offer); the shop's owners get a notice with ids only, and the reason stays on the offer. The caller refreshes the
 * feed after the commit.
 */
export async function removeOffer(
  scope: AdminScope,
  input: { offerId: string; reason: string; ip: string },
  tx: Transaction,
): Promise<{ removed: true }> {
  if (!OFFER_REMOVERS.includes(scope.role)) throw new AppError("FORBIDDEN");
  const reason = input.reason.trim();
  const length = Array.from(reason).length;
  if (length < REMOVE_REASON.min || length > REMOVE_REASON.max) {
    const message = `Give a reason of ${String(REMOVE_REASON.min)}–${String(REMOVE_REASON.max)} characters.`;
    throw new AppError("VALIDATION", message, { reason: [message] });
  }
  const offer = await removeOfferRow(scope, { offerId: input.offerId, reason }, tx);
  if (!offer) throw new AppError("NOT_FOUND", "We couldn't find a published offer to remove.");
  await notify(scope, tx, await activeOwnerIds(scope, tx, offer.shopId), {
    type: "offer_removed",
    shopId: offer.shopId,
    payload: { shopId: offer.shopId, offerId: input.offerId },
  });
  await audit(tx, {
    actor: scope,
    action: "offer.removed",
    entity: "offer",
    entityId: input.offerId,
    meta: { shopId: offer.shopId },
    ip: input.ip,
  });
  return { removed: true };
}
