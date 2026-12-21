import "server-only";
import {
  ANNOUNCEMENT_MESSAGES as M,
  type AnnouncementStatus,
  checkSendTime,
  noticeFits,
  type NoticeQuota,
  noticeQuota,
  parseSendTime,
  quotaLabel,
  quotaUsedByLabel,
} from "@/lib/announcements";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { offerPhase } from "@/lib/offers/rules";
import { planAllows } from "@/lib/plan-state";
import type { ShopReadScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { marketingAllowed, notifyMarketing } from "@/server/notifications/marketing";
import { notify } from "@/server/notifications/notify";
import {
  type AnnouncementRow,
  announcementOfShop,
  announcementRecipientsPage,
  cancelAnnouncementRow,
  deleteAnnouncementNotice,
  dueAnnouncementIds,
  insertAnnouncement,
  insertShopNotice,
  listShopAnnouncements,
  shopNoticeSlots,
  lockAnnouncementForSend,
  lockShopAnnouncement,
  lockShopNotices,
  readLinkedOffer,
  shopNoticeTimes,
  updateAnnouncementSend,
} from "@/server/repos/announcements";
import { listOffers, readOffer } from "@/server/repos/offers";
import { planOwnerIds, shopPlanGate } from "@/server/repos/plan-states";
import { readShopCountry } from "@/server/repos/shop-settings";
import { readTeam } from "@/server/repos/staff";
import { audit } from "./audit";
import {
  NOTICE_PAGE,
  type NoticeSweepRun,
  pageProgress,
  sendInPages,
  sweepNotices,
} from "./notice-sweep";
import { assertPlanAllows, effectiveStatusOf } from "./plan-guard";

/**
 * Announcements (P3-08; PRODUCT §9, §14 "Announcements", §15; COMPLIANCE §3; DECISIONS 6 Dec "P3-08"). The owner
 * composes, schedules and cancels; push + inbox only (marketing: `notifyMarketing`, never email). Every notice the
 * shop sends (announcements, offer notifications, happy-hour start notices) takes a slot of the shop's cap, 2 per
 * rolling 7 days, through `takeNoticeSlot` under the shop's notice lock; the database (`shop_notices_cap`) holds the
 * same rule. Restricted, suspended and closed shops can't announce (C-141); a closed shop's members get only the
 * system's closure notice.
 */

const ownerOnly = (scope: ShopScope): void => {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN", M.noPermission);
};

export type SendWhen = { kind: "now" } | { kind: "at"; day: string; time: string };

export type ScheduleInput = {
  title: string;
  body: string;
  offerId: string | null;
  /** Only members who confirmed they're 18+ (P3-C close S2); a linked 18+ offer turns it on whatever this says. */
  adultsOnly: boolean;
  when: SendWhen;
  ip: string;
};

/** The instant a send goes out: now, or a valid future date and time on the shop's clock (VALIDATION with why not). */
function sendTimeOf(when: SendWhen, now: Date, country: CountryCode): Date {
  if (when.kind === "now") return now;
  const parsed = parseSendTime(when.day, when.time, country);
  const checked = parsed.ok ? checkSendTime(parsed.at, now) : parsed;
  if (!checked.ok) throw new AppError("VALIDATION", checked.message, { when: [checked.message] });
  return checked.at;
}

/** A notice slot: taken, or refused with when the next one frees (null: none frees by time). */
export type NoticeSlot = { ok: true } | { ok: false; freesAt: Date | null };

/**
 * Takes one slot of the shop's notice cap at `at` for this notice, or says when one frees (P3-C close M3: the caller
 * decides, an announcement refuses, an offer publishes "not notified"). The caller's transaction holds the shop's
 * notice lock until it commits. Used by announcements, an offer's notification (P3-04 `notify`) and a happy-hour start
 * notice (P3-09) through the same ledger.
 */
export async function takeNoticeSlot(
  scope: ShopScope | SystemScope,
  tx: Transaction,
  notice: {
    shopId: string;
    kind: "announcement" | "offer" | "happy_hour";
    refId: string;
    at: Date;
  },
): Promise<NoticeSlot> {
  await lockShopNotices(scope, tx, notice.shopId);
  const times = await shopNoticeTimes(scope, notice.shopId, { from: notice.at, to: notice.at }, tx);
  if (!noticeFits(times, notice.at))
    return { ok: false, freesAt: noticeQuota(times, notice.at).freesAt };
  await insertShopNotice(scope, tx, {
    shopId: notice.shopId,
    kind: notice.kind,
    refId: notice.refId,
    countsAt: notice.at,
  });
  return { ok: true };
}

/** Compose and schedule (or send now). One transaction: plan wall, owner, link, cap, row, slot, audit. */
export async function scheduleAnnouncement(
  scope: ShopScope,
  input: ScheduleInput,
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ announcementId: string; sendAt: Date }> {
  ownerOnly(scope);
  await assertPlanAllows(scope, tx, "announcement", now);
  // DI-03: the shop's own clock, from its row (never the client).
  const country = await readShopCountry(scope, tx);
  const sendAt = sendTimeOf(input.when, now, country);
  let adultsOnly = input.adultsOnly;
  if (input.offerId !== null) {
    // Another shop's offer reads as none (RLS + inShop); a draft, scheduled, ended or removed offer isn't live.
    const offer = await readOffer(scope, input.offerId, tx);
    if (!offer || offerPhase(offer, now) !== "running")
      throw new AppError("VALIDATION", M.offerGone, { offerId: [M.offerGone] });
    adultsOnly ||= offer.ageRestricted;
  }
  const id = newId();
  // The row goes in before its slot only because the ledger's guard reads it; a refused slot rolls both back.
  await insertAnnouncement(scope, tx, {
    id,
    title: input.title,
    body: input.body,
    offerId: input.offerId,
    adultsOnly,
    sendAt,
  });
  const slot = await takeNoticeSlot(scope, tx, {
    shopId: scope.shopId,
    kind: "announcement",
    refId: id,
    at: sendAt,
  });
  if (!slot.ok) {
    const message = M.capReached(slot.freesAt, country);
    throw new AppError("CONFLICT", message, { when: [message] });
  }
  await audit(tx, {
    actor: scope,
    action: "announcement.scheduled",
    entity: "announcement",
    entityId: id,
    meta: {
      sendAt: sendAt.toISOString(),
      now: input.when.kind === "now",
      offerId: input.offerId,
      adultsOnly,
    },
    ip: input.ip,
  });
  // "Send now" goes at once; a scheduled one is picked up by the minute sweep at its time.
  if (input.when.kind === "now")
    await writeOutbox(scope, tx, "notifications", "announcement", { announcementId: id });
  return { announcementId: id, sendAt };
}

/** Cancel a scheduled announcement before its send starts; its slot frees at once. */
export async function cancelAnnouncement(
  scope: ShopScope,
  input: { announcementId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ status: "cancelled" }> {
  ownerOnly(scope);
  const row = await lockShopAnnouncement(scope, tx, input.announcementId);
  if (!row) throw new AppError("NOT_FOUND", M.notFound);
  // Its send time has come (the sweep may not have picked it up yet): it is going out (P3-C close L13).
  if (row.status === "sent" || row.status === "sending" || row.sendAt <= now)
    throw new AppError("CONFLICT", M.alreadySent);
  if (row.status === "cancelled") throw new AppError("CONFLICT", M.alreadyCancelled);
  if (row.status !== "scheduled") throw new AppError("CONFLICT", M.notScheduled);
  if (!(await cancelAnnouncementRow(scope, tx, row.id)))
    throw new AppError("CONFLICT", M.notScheduled);
  await deleteAnnouncementNotice(scope, tx, row.id);
  await audit(tx, {
    actor: scope,
    action: "announcement.cancelled",
    entity: "announcement",
    entityId: row.id,
    meta: { sendAt: row.sendAt.toISOString() },
    ip: input.ip,
  });
  return { status: "cancelled" };
}

/** History rows the page lists (newest send time first). */
export const HISTORY_ROWS = 50;

/**
 * A history row as the shop sees it: an 18+ only send carries no count, which would give away how many members
 * confirmed 18+ (and, against an everyone send, how many muted; P5-06 M1, DECISIONS "the shop never sees who or how
 * many").
 */
export type AnnouncementHistoryRow = Omit<AnnouncementRow, "recipientCount"> & {
  recipientCount: number | null;
};

export type AnnouncementsView = {
  /** The shop's country: the page's times are on its clock (DI-03). */
  country: CountryCode;
  history: AnnouncementHistoryRow[];
  quota: NoticeQuota;
  /** "1 of 2 left; next frees 9 Dec, 14:05". */
  quotaLabel: string;
  /**
   * "Used: Sam Patel (offer), 7 Dec, 14:05 · …" (P3-14, human 8 Dec): who used the slots, by name only for the owner;
   * the team sees kinds and times. Null when no slot counts.
   */
  usedByLabel: string | null;
  /** The shop's offers running now (newest first): what a new announcement may link to. */
  offers: { id: string; title: string; ageRestricted: boolean }[];
};

/** Offers the page reads to find the running ones (the Offers page's own limit). */
const OFFER_ROWS = 100;

/** The Announcements page: history, the quota for a send now, linkable offers (the plan lock: `readPlanView`). */
export async function loadAnnouncements(
  scope: ShopReadScope,
  now: Date = new Date(),
): Promise<AnnouncementsView> {
  // Names come from the owner-only team list (`shop_team()`), for the owner only: staff get none (security design
  // check 1), and an admin viewing the shop never sees the composer that shows the line (review LOW 2).
  const named = scope.kind === "shop" && scope.role === "owner";
  const [history, slots, offers, team, country] = await Promise.all([
    listShopAnnouncements(scope, HISTORY_ROWS),
    shopNoticeSlots(scope, scope.shopId, now),
    listOffers(scope, OFFER_ROWS),
    named ? readTeam(scope) : Promise.resolve([]),
    readShopCountry(scope),
  ]);
  const quota = noticeQuota(
    slots.map((x) => x.countsAt),
    now,
  );
  // Only the name leaves this function: no email or user id reaches the page (design check 5).
  const names = new Map(team.map((m) => [m.userId, m.name]));
  return {
    country,
    history: history.map((r) => (r.adultsOnly ? { ...r, recipientCount: null } : r)),
    quota,
    quotaLabel: quotaLabel(quota, country),
    usedByLabel: quotaUsedByLabel(
      slots.map((x) => ({
        countsAt: x.countsAt,
        kind: x.kind,
        who: !named || x.usedBy === null ? null : (names.get(x.usedBy) ?? "A former team member"),
      })),
      now,
      country,
    ),
    offers: offers
      .filter((o) => offerPhase(o, now) === "running")
      .map((o) => ({ id: o.id, title: o.title, ageRestricted: o.ageRestricted })),
  };
}

// ── the send job ────────────────────────────────────────────────────────────────────────────────────────────

export type SendResult = { status: AnnouncementStatus | "missing"; recipients: number };

/**
 * Sends one due announcement, page by page (`notifications:announcement` and the minute sweep both land here). Each
 * page runs in its own transaction holding the row lock: the plan wall at the first step (not allowed → not sent, slot
 * freed, owners told), then the next page of members who accept the shop's "offers" marketing (checked now, through
 * `notifyMarketing`'s consent predicate), their inbox rows and push job, and the cursor. A second worker waits on the
 * lock and carries on from the cursor, so nobody gets it twice. The linked offer rides along only while it is live.
 */
export async function sendAnnouncement(
  scope: SystemScope,
  announcementId: string,
  now: Date = new Date(),
): Promise<SendResult> {
  return sendInPages(scope, async (tx) => {
    const a = await lockAnnouncementForSend(scope, tx, announcementId);
    if (!a) return { done: true, status: "missing" as const };
    if ((a.status !== "scheduled" && a.status !== "sending") || a.sendAt > now)
      return { done: true, status: a.status };
    if (a.status === "scheduled" && !(await announceAllowed(scope, tx, a.shopId, now))) {
      await notSent(scope, tx, a);
      return { done: true, status: "not_sent" as const };
    }
    // The shop's plan stopped marketing mid-send (restricted, closed): nobody else is told, so it ends here rather
    // than walking every page writing nothing (P3-C close L10).
    if (a.status === "sending" && !(await marketingAllowed(scope, tx, a.shopId, now))) {
      await updateAnnouncementSend(scope, tx, a.id, { status: "sent", sentAt: now });
      return { done: true, status: "sent" as const };
    }
    const link = a.offerId ? await readLinkedOffer(scope, tx, a.offerId, a.shopId, now) : null;
    const adultsOnly = a.adultsOnly || (link?.adultsOnly ?? false);
    const page = await announcementRecipientsPage(scope, tx, {
      shopId: a.shopId,
      after: a.sendCursor,
      adultsOnly,
      limit: NOTICE_PAGE,
    });
    const sent = await notifyMarketing(
      scope,
      tx,
      page.map((p) => p.userId),
      {
        type: "announcement",
        shopId: a.shopId,
        payload: {
          shopId: a.shopId,
          announcementId: a.id,
          ...(a.offerId && link?.live ? { offerId: a.offerId } : {}),
          title: a.title,
          body: a.body,
        },
        adultsOnly,
      },
      now,
    );
    const progress = pageProgress(page, a.sendCursor, sent, now);
    await updateAnnouncementSend(scope, tx, a.id, progress.write);
    return progress.step;
  });
}

async function announceAllowed(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
  now: Date,
): Promise<boolean> {
  const gate = await shopPlanGate(scope, tx, shopId);
  return gate !== null && planAllows("announcement", effectiveStatusOf(gate, now));
}

/** The plan stopped it: not sent, slot freed, the owners told once (in-app + push), on record. */
async function notSent(scope: SystemScope, tx: Transaction, a: AnnouncementRow): Promise<void> {
  await updateAnnouncementSend(scope, tx, a.id, { status: "not_sent" });
  await deleteAnnouncementNotice(scope, tx, a.id);
  const owners = await planOwnerIds(scope, tx, a.shopId);
  await notify(scope, tx, owners, {
    type: "announcement_not_sent",
    shopId: a.shopId,
    payload: { shopId: a.shopId, announcementId: a.id },
    dedupe: { key: `announcement-not-sent:${a.id}`, createdAt: a.sendAt },
  });
  await audit(tx, {
    actor: scope,
    action: "announcement.not_sent",
    entity: "announcement",
    entityId: a.id,
    meta: { shopId: a.shopId, reason: "plan" },
  });
}

/** `notifications:announcement` ("Send now"): only the producing shop's announcement. */
export async function sendShopAnnouncement(
  scope: SystemScope,
  input: { announcementId: string; shopId: string },
  now: Date = new Date(),
): Promise<SendResult> {
  if (!(await announcementOfShop(scope, input.announcementId, input.shopId)))
    return { status: "missing", recipients: 0 };
  return sendAnnouncement(scope, input.announcementId, now);
}

/** Due announcements per sweep run (each sends in full; the rest wait a minute). */
const SWEEP_BATCH = 20;

/** `scheduled:announcements-send`, every minute: every announcement due by now goes out. */
export async function sendDueAnnouncements(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<NoticeSweepRun> {
  const ids = await dueAnnouncementIds(scope, now, SWEEP_BATCH);
  return sweepNotices("announcement", ids, (id) => sendAnnouncement(scope, id, now));
}
