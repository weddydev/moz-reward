import "server-only";
import {
  noticeFits,
  noticeQuota,
  OFFER_NOTICE_MESSAGES,
  type OfferNoticeStatus,
} from "@/lib/announcements";
import { planAllows } from "@/lib/plan-state";
import type { ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { writeOutbox } from "@/server/jobs/outbox";
import { notifyMarketing } from "@/server/notifications/marketing";
import { transaction } from "@/server/repos/_base";
import { lockShopNotices, shopNoticeTimes } from "@/server/repos/announcements";
import {
  deleteScheduledOfferNotice,
  dueOfferNoticeIds,
  insertOfferNotice,
  lockOfferNoticeForSend,
  offerNoticeRecipientsPage,
  readNoticeOffer,
  releaseOfferNoticeSlot,
  updateOfferNoticeSend,
} from "@/server/repos/offer-notices";
import type { OfferRecord } from "@/server/repos/offers";
import { shopPlanGate } from "@/server/repos/plan-states";
import { takeNoticeSlot } from "./announcements";
import { audit } from "./audit";
import { effectiveStatusOf } from "./plan-guard";

/**
 * An offer's notification (P3-04 `notify`, P3-08 step B; PRODUCT §9, §14; DECISIONS 6 Dec "P3-08 step B"). Chosen at
 * publish, it takes a slot of the shop's notice cap at the offer's start (now, or a later start) and goes then: push +
 * inbox (`offer_new`, marketing "offers") to the members who accept the shop's offers, a segment offer's segment only,
 * checked at the send. A full cap never stops the offer: it publishes, "not notified". A moved start moves the notice
 * (taken again at the new start, or not notified); ending the offer before it goes frees the slot.
 */

/** What happened to the offer's notification on this write (the editor's toast; absent: not asked for). */
export type OfferNoticeOutcome =
  { notice: "scheduled"; sendAt: Date } | { notice: "not_notified"; message: string };

/**
 * At publish (or a moved start): a notice at the offer's start if the cap has room, else not notified. Runs in the
 * caller's transaction, under the shop's notice lock until it commits. Null: the offer didn't ask for one.
 */
export async function planOfferNotice(
  scope: ShopScope,
  tx: Transaction,
  offer: OfferRecord,
  now: Date,
  on: "publish" | "move" = "publish",
): Promise<OfferNoticeOutcome | null> {
  if (!offer.notify || offer.status !== "live" || (offer.audience as string) === "private")
    return null;
  const sendAt = offer.startsAt && offer.startsAt > now ? offer.startsAt : now;
  await lockShopNotices(scope, tx, scope.shopId);
  const times = await shopNoticeTimes(scope, scope.shopId, { from: sendAt, to: sendAt }, tx);
  if (!noticeFits(times, sendAt)) {
    return {
      notice: "not_notified",
      message: (on === "move"
        ? OFFER_NOTICE_MESSAGES.movedNotNotified
        : OFFER_NOTICE_MESSAGES.notNotified)(noticeQuota(times, sendAt).freesAt),
    };
  }
  // The row goes in before its slot only because the ledger's guard reads it (as an announcement).
  await insertOfferNotice(scope, tx, { offerId: offer.id, sendAt });
  await takeNoticeSlot(scope, tx, {
    shopId: scope.shopId,
    kind: "offer",
    refId: offer.id,
    at: sendAt,
  });
  // Starting now: it goes at once; a later start is picked up by the minute sweep at its time.
  if (sendAt.getTime() === now.getTime())
    await writeOutbox(scope, tx, "notifications", "offer_new", { offerId: offer.id });
  return { notice: "scheduled", sendAt };
}

/** A live offer's start moved before it started: its scheduled notice moves with it (or isn't sent, cap full). */
export async function moveOfferNotice(
  scope: ShopScope,
  tx: Transaction,
  offer: OfferRecord,
  now: Date,
): Promise<OfferNoticeOutcome | null> {
  if (!(await deleteScheduledOfferNotice(scope, tx, offer.id))) return null;
  return planOfferNotice(scope, tx, offer, now, "move");
}

/** The offer ended before its notice went: the notice goes and its slot frees. */
export async function dropOfferNotice(
  scope: ShopScope,
  tx: Transaction,
  offerId: string,
): Promise<boolean> {
  return deleteScheduledOfferNotice(scope, tx, offerId);
}

// ── the send job ────────────────────────────────────────────────────────────────────────────────────────────

/** Members per transaction (one notice call, one realtime hint, one push job). */
const PAGE = 100;

export type OfferNoticeSendResult = { status: OfferNoticeStatus | "missing"; recipients: number };

/**
 * Sends one due offer notice, page by page (`notifications:offer_new` and the minute sweep both land here). Each page
 * runs in its own transaction holding the row lock. At the first step: the offer must be running and the shop's plan
 * must allow announcements (C-141), else not sent and the slot freed. Then the next page of members who accept the
 * shop's offers (and, for a segment offer, are in it now), their inbox rows and push job, and the cursor. An offer
 * that stops running mid-send stops the send there (sent to those reached).
 */
export async function sendOfferNotice(
  scope: SystemScope,
  offerId: string,
  now: Date = new Date(),
): Promise<OfferNoticeSendResult> {
  let recipients = 0;
  for (;;) {
    const step = await transaction(scope, async (tx) => {
      const n = await lockOfferNoticeForSend(scope, tx, offerId);
      if (!n) return { done: true, status: "missing" as const };
      if ((n.status !== "scheduled" && n.status !== "sending") || n.sendAt > now)
        return { done: true, status: n.status };
      const offer = await readNoticeOffer(scope, tx, offerId, n.shopId, now);
      if (n.status === "scheduled") {
        const gate = await shopPlanGate(scope, tx, n.shopId);
        const allowed = gate !== null && planAllows("announcement", effectiveStatusOf(gate, now));
        if (!offer?.running || !allowed) {
          await updateOfferNoticeSend(scope, tx, offerId, { status: "not_sent" });
          await releaseOfferNoticeSlot(scope, tx, offerId);
          await audit(tx, {
            actor: scope,
            action: "offer.notice_not_sent",
            entity: "offer",
            entityId: offerId,
            meta: { shopId: n.shopId, reason: allowed ? "offer" : "plan" },
          });
          return { done: true, status: "not_sent" as const };
        }
      } else if (!offer?.running) {
        await updateOfferNoticeSend(scope, tx, offerId, { status: "sent", sentAt: now });
        return { done: true, status: "sent" as const };
      }
      const page = await offerNoticeRecipientsPage(scope, tx, {
        shopId: n.shopId,
        after: n.sendCursor,
        adultsOnly: offer.adultsOnly,
        segment: offer.audience === "segment" ? offer.segment : null,
        limit: PAGE,
        now,
      });
      const sent = await notifyMarketing(
        scope,
        tx,
        page.map((p) => p.userId),
        {
          type: "offer_new",
          shopId: n.shopId,
          payload: { shopId: n.shopId, offerId },
          adultsOnly: offer.adultsOnly,
        },
        now,
      );
      const finished = page.length < PAGE;
      await updateOfferNoticeSend(scope, tx, offerId, {
        status: finished ? "sent" : "sending",
        sendCursor: page.at(-1)?.membershipId ?? n.sendCursor,
        addRecipients: sent,
        ...(finished ? { sentAt: now } : {}),
      });
      return { done: finished, status: finished ? ("sent" as const) : ("sending" as const), sent };
    });
    recipients += "sent" in step ? step.sent : 0;
    if (step.done) return { status: step.status, recipients };
  }
}

/** `notifications:offer_new` (an offer that starts at publish): only the producing shop's offer. */
export async function sendShopOfferNotice(
  scope: SystemScope,
  input: { offerId: string; shopId: string },
  now: Date = new Date(),
): Promise<OfferNoticeSendResult> {
  const owned = await transaction(scope, async (tx) => {
    const n = await lockOfferNoticeForSend(scope, tx, input.offerId);
    return n?.shopId === input.shopId;
  });
  if (!owned) return { status: "missing", recipients: 0 };
  return sendOfferNotice(scope, input.offerId, now);
}

/** Due offer notices per sweep run (each sends in full; the rest wait a minute). */
const SWEEP_BATCH = 20;

/** Part of `scheduled:announcements-send`, every minute: every offer notice due by now goes out. */
export async function sendDueOfferNotices(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<{ sent: number; notSent: number; recipients: number }> {
  const run = { sent: 0, notSent: 0, recipients: 0 };
  for (const id of await dueOfferNoticeIds(scope, now, SWEEP_BATCH)) {
    const r = await sendOfferNotice(scope, id, now);
    if (r.status === "sent") run.sent += 1;
    if (r.status === "not_sent") run.notSent += 1;
    run.recipients += r.recipients;
  }
  return run;
}
