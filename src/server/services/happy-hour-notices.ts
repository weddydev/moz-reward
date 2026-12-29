import "server-only";
import { noticeFits } from "@/lib/announcements";
import { newId } from "@/lib/id";
import { activeWindowAt, asHappyHourPercent, type HappyHourClock } from "@/lib/loyalty/happy-hour";
import { planAllows } from "@/lib/plan-state";
import { shopWall } from "@/lib/time";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { log } from "@/server/log";
import { marketingAllowed, notifyMarketing } from "@/server/notifications/marketing";
import { reportUnexpected } from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import {
  announcementRecipientsPage,
  insertShopNotice,
  lockShopNotices,
  shopNoticeTimes,
} from "@/server/repos/announcements";
import {
  happyHoursInForce,
  insertHappyHourNotice,
  lockHappyHourNoticeForSend,
  noticedHappyHourRuns,
  noticedRunKey,
  readHappyHourNotice,
  sendingHappyHourNoticeIds,
  shopsWithStartNotice,
  updateHappyHourNoticeSend,
} from "@/server/repos/happy-hour-notices";
import { shopPlanGate } from "@/server/repos/plan-states";
import { audit } from "./audit";
import {
  emptyNoticeSweep,
  NOTICE_PAGE,
  type NoticeSweepRun,
  pageProgress,
  sendInPages,
} from "./notice-sweep";
import { effectiveStatusOf } from "./plan-guard";

/**
 * P3-09 happy-hour start notices (PRODUCT §9, §10; DECISIONS 6 Dec "P3-09 step C"). Every minute (`announcements-send`):
 *
 * 1. **Plan.** For each shop whose programme in force asks for a notice, the window running now (if any, and in its
 *    first half: `startNoticeInTime`) gets one row
 *    per run of the window (unique by shop and start, so a window is noticed once, also when the sweep is late or runs
 *    twice). Under the shop's notice lock: the plan wall first (C-140 `push-marketing`: restricted, suspended or
 *    closed → `skipped`/plan, no slot), then the shop's cap (2 per rolling 7 days with announcements and offer notices:
 *    full → `skipped`/cap, no slot), else `sending` with its `shop_notices` slot counting now.
 * 2. **Send.** Pages of members who accept "offers" marketing from the shop (opted in, not muted, category on) at send
 *    time, written through `notifyMarketing` (inbox + push job; quiet hours and the cross-shop cap are the
 *    dispatcher's, which drops a push held past `endsAt`). A run that reaches the window's end stops: what is left
 *    isn't sent.
 */

/** Notices sent per sweep run (each in full); the rest wait a minute. */
const SEND_BATCH = 20;

export type HappyHourPlanRun = { planned: number; capped: number; planBlocked: number };

/**
 * A start notice is taken only in the first half of its window (P3-D close M3, DECISIONS 7 Dec): a sweep that runs late,
 * or a window saved when it is already well under way, would tell members "Happy hour started" with minutes left and
 * spend one of the shop's 2-in-7-days notice slots on it. Nothing is recorded, so no slot is used.
 */
export function startNoticeInTime(w: { startsAt: Date; endsAt: Date }, now: Date): boolean {
  const half = (w.endsAt.getTime() - w.startsAt.getTime()) / 2;
  return now.getTime() < w.startsAt.getTime() + half;
}

/** Step 1: takes the notice of every window that is running now, in its first half, and has none yet. */
export async function planHappyHourNotices(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<HappyHourPlanRun> {
  const run: HappyHourPlanRun = { planned: 0, capped: 0, planBlocked: 0 };
  const due = (await shopsWithStartNotice(scope, now)).flatMap((shop) => {
    const w = activeWindowAt(shop.happyHours, now);
    return w && startNoticeInTime(w, now) ? [{ shopId: shop.shopId, startsAt: w.startsAt, w }] : [];
  });
  // A window already noticed (every later minute of it) is skipped here, without the shop's notice lock (L5).
  const noticed = await noticedHappyHourRuns(scope, due);
  for (const { shopId, w } of due) {
    if (noticed.has(noticedRunKey(shopId, w.startsAt))) continue;
    try {
      const outcome = await transaction(scope, (tx) =>
        takeStartNotice(scope, tx, { shopId, window: w, now }),
      );
      if (outcome === "sending") run.planned += 1;
      if (outcome === "cap") run.capped += 1;
      if (outcome === "plan") run.planBlocked += 1;
    } catch (err) {
      // One shop's failure never stops the others (ENGINEERING §5); the next minute tries it again.
      log().error({ err, shopId }, "happy hour notice plan failed; retried next minute");
      reportUnexpected(err, { where: "announcements-send:happy_hour_plan" });
    }
  }
  return run;
}

async function takeStartNotice(
  scope: SystemScope,
  tx: Transaction,
  input: {
    shopId: string;
    window: { startsAt: Date; endsAt: Date; percent: number; start: string; end: string };
    now: Date;
  },
): Promise<"exists" | "sending" | "cap" | "plan"> {
  const { shopId, window: w, now } = input;
  await lockShopNotices(scope, tx, shopId);
  if (await readHappyHourNotice(scope, tx, shopId, w.startsAt)) return "exists";
  const id = newId();
  const row = {
    id,
    shopId,
    startsAt: w.startsAt,
    endsAt: w.endsAt,
    percent: w.percent,
    sendAt: now,
  };
  const gate = await shopPlanGate(scope, tx, shopId);
  const skip = async (reason: "plan" | "cap"): Promise<"plan" | "cap"> => {
    await insertHappyHourNotice(scope, tx, { ...row, status: "skipped", skipReason: reason });
    await audit(tx, {
      actor: scope,
      action: "happy_hour.notice_skipped",
      entity: "shop",
      entityId: shopId,
      meta: { noticeId: id, reason },
    });
    return reason;
  };
  if (!gate || !planAllows("push-marketing", effectiveStatusOf(gate, now))) return skip("plan");
  const times = await shopNoticeTimes(scope, shopId, { from: now, to: now }, tx);
  if (!noticeFits(times, now)) return skip("cap");
  // The row goes in before its slot: the cap trigger checks the slot against it.
  await insertHappyHourNotice(scope, tx, { ...row, status: "sending", skipReason: null });
  await insertShopNotice(scope, tx, { shopId, kind: "happy_hour", refId: id, countsAt: now });
  return "sending";
}

export type HappyHourSendResult = {
  status: "sent" | "sending" | "skipped" | "missing";
  recipients: number;
};

/** Step 2: sends one notice in pages, until it is out or its window has ended. */
export async function sendHappyHourNotice(
  scope: SystemScope,
  id: string,
  now: Date = new Date(),
): Promise<HappyHourSendResult> {
  return sendInPages(scope, async (tx) => {
    const n = await lockHappyHourNoticeForSend(scope, tx, id);
    if (!n) return { done: true, status: "missing" as const };
    if (n.status !== "sending") return { done: true, status: n.status };
    // The happy hour is over, or the shop's plan stopped marketing mid-send: the members not reached yet aren't
    // told about it.
    if (
      n.endsAt.getTime() <= now.getTime() ||
      !(await marketingAllowed(scope, tx, n.shopId, now))
    ) {
      await updateHappyHourNoticeSend(scope, tx, n.id, { status: "sent", sentAt: now });
      return { done: true, status: "sent" as const };
    }
    const page = await announcementRecipientsPage(scope, tx, {
      shopId: n.shopId,
      after: n.sendCursor,
      adultsOnly: false,
      limit: NOTICE_PAGE,
    });
    const sent = await notifyMarketing(
      scope,
      tx,
      page.map((p) => p.userId),
      {
        type: "happy_hour_started",
        shopId: n.shopId,
        payload: {
          shopId: n.shopId,
          noticeId: n.id,
          percent: asHappyHourPercent(n.percent),
          until: untilOf(n.endsAt, await clockOf(scope, tx, n)),
          endsAt: n.endsAt.toISOString(),
        },
        adultsOnly: false,
      },
      now,
    );
    const progress = pageProgress(page, n.sendCursor, sent, now);
    await updateHappyHourNoticeSend(scope, tx, n.id, progress.write);
    return progress.step;
  });
}

/** "HH:MM" of the window's end on its clock, as the shop set it (`windowSpan` maps it back to this wall time). */
const untilOf = (endsAt: Date, clock: HappyHourClock | undefined): string =>
  new Date(shopWall(endsAt.getTime(), clock)).toISOString().slice(11, 16);

/**
 * The clock the noticed window was set on: the programme version in force when it started (security check L6), so a
 * clock saved while the notice goes out changes nothing. A window saved after its own start isn't in that version;
 * then it is the version the notice was taken from (`sendAt`).
 */
async function clockOf(
  scope: SystemScope,
  tx: Transaction,
  n: { shopId: string; startsAt: Date; endsAt: Date; sendAt: Date },
): Promise<HappyHourClock | undefined> {
  for (const at of [n.startsAt, n.sendAt]) {
    const h = await happyHoursInForce(scope, tx, n.shopId, at);
    if (h && activeWindowAt(h, n.startsAt)?.endsAt.getTime() === n.endsAt.getTime()) return h.clock;
  }
  return undefined;
}

/** The minute sweep's happy-hour half: plan, then send what is going out (each notice on its own). */
export async function runHappyHourNotices(
  scope: SystemScope,
  now: Date = new Date(),
): Promise<NoticeSweepRun & HappyHourPlanRun> {
  const plan = await planHappyHourNotices(scope, now);
  const run = emptyNoticeSweep();
  for (const id of await sendingHappyHourNoticeIds(scope, SEND_BATCH)) {
    try {
      const r = await sendHappyHourNotice(scope, id, now);
      if (r.status === "sent") run.sent += 1;
      run.recipients += r.recipients;
    } catch (err) {
      run.failed += 1;
      log().error({ err, id }, "happy hour notice send failed; retried at the next sweep");
      reportUnexpected(err, { where: "announcements-send:happy_hour" });
    }
  }
  run.notSent = plan.capped + plan.planBlocked;
  return { ...run, ...plan };
}
