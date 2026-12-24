import "server-only";
import { pushTtlSeconds, inQuietHours, quietHoursEnd } from "@/lib/push-schedule";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { env } from "@/server/env";
import { pushTransport, type PushTransport, type PushUrgency } from "@/server/integrations/push";
import { log } from "@/server/log";
import { marketingAllowed } from "@/server/notifications/marketing";
import { pushEndpointAllowed } from "@/server/notifications/push-endpoint";
import { buildPushPayload, pushTopic } from "@/server/notifications/push-payload";
import { classifyPushOutcome } from "@/server/notifications/push-status";
import {
  ADMIN_NOTICE_TYPES,
  NOTIFICATION_TYPES,
  type NotificationType,
} from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import { transactionalPushRecipients } from "@/server/repos/marketing";
import {
  type AnnouncementContent,
  admitToPushCap,
  announcementContentById,
  claimPushDelivery,
  deletePushSubscription,
  dropPushDeliveries,
  failExhaustedPushDeliveries,
  heldPushDeliveriesUntil,
  insertPushDeliveries,
  lockPushCap,
  marketingPushRecipients,
  offerContentById,
  type OfferContent,
  pendingPushDeliveries,
  type PushNotificationRow,
  pushShopsById,
  readNotificationsForPush,
  settlePushDelivery,
  touchPushSubscription,
} from "@/server/repos/push-dispatch";
import { opsAlert } from "@/server/security/alert";
import { JobDeferral } from "./defer";

/**
 * The push channel of the dispatch interface (P3-07 step B; PRODUCT §9, COMPLIANCE §3; security design MUSTs 3, 4,
 * 7, 9–12). `notify()` / `notifyMarketing()` write one outbox row per call naming the notifications it created (ids
 * and their shared creation time only: never an endpoint, MUST 5); the job `notifications:push(-system)` runs this.
 *
 * 1. Quiet hours (marketing only): 21:00–08:00 on the shop's own clock parks the job until its 08:00 (`JobDeferral` →
 *    the outbox row's `deferred_until`); at release everything below runs again from scratch.
 * 2. Plan (one transaction, committed before any send): the consent rule at send time (`mayNotify`'s SQL twins: opt-in,
 *    mute, category, plan state, left, erased; for transactional push the mute or the shop's Settings switch), the
 *    content still live (marketing: its offer), the cross-shop cap (5 per rolling 7 days; per-user advisory lock in
 *    ascending id order; once per notification, only with a live device), then one delivery row per live device.
 * 3. Send, in pages of 500 deliveries: each page re-checks consent (a mute mid fan-out wins) and drops what no longer
 *    may go (session ended, endpoint no longer valid, content ended); each attempt claims its delivery with a lease,
 *    so a second job for the same notification can't send it too; at most 10 sends in flight.
 * 4. Answers (push-status.ts): sent; 404/410 delete the device; 429/5xx back off up to 5 attempts (the job parks until
 *    the latest retry time); 400/403/413/30x fail without retry or delete and alert the operators once per job.
 *
 * A push is at-least-once: a crash between a send and its settle re-sends that one after the lease; the service
 * worker's `tag` and the `Topic` header (both the notification id) replace it in place.
 */
const SCOPE = systemScope(
  "job notifications:push: consent, cap and fan-out of a notification's push to the recipient's own devices",
);

export const PUSH_PAGE = 500;
export const PUSH_CONCURRENCY = 10;
/** One attempt's lease: longer than a send can take (10 s timeout), short enough for a crashed job's retry. */
export const PUSH_LEASE_MS = 2 * 60_000;

export type PushJob = { notificationIds: string[]; createdAt: string };
export type PushDeps = {
  now?: () => Date;
  transport?: PushTransport;
  pageSize?: number;
  concurrency?: number;
  origin?: string;
};
export type PushRunResult = {
  notifications: number;
  sent: number;
  gone: number;
  failed: number;
  dropped: number;
  capped: number;
  retrying: number;
};

/** A tenant producer may only push what it was allowed to write (C-89's rule, as for the notification email). */
function producedBy(producer: TenantScope | null, row: PushNotificationRow): boolean {
  if (producer === null) return true;
  if (producer.kind === "shop") return row.shopId === producer.shopId;
  if (producer.kind === "admin")
    return row.shopId !== null && (ADMIN_NOTICE_TYPES as readonly string[]).includes(row.type);
  return false;
}

const typeOf = (row: PushNotificationRow): NotificationType | null =>
  Object.hasOwn(NOTIFICATION_TYPES, row.type) ? (row.type as NotificationType) : null;

/** P3-08: an announcement is its own content; its linked offer neither gates nor times its push. */
const announcementIdOf = (row: PushNotificationRow): string | null =>
  row.type === "announcement" && typeof row.payload.announcementId === "string"
    ? row.payload.announcementId
    : null;

const offerIdOf = (row: PushNotificationRow): string | null =>
  row.type !== "announcement" && typeof row.payload.offerId === "string"
    ? row.payload.offerId
    : null;

/**
 * When a marketing row's content stops being worth a push (its offer's end; an offer reminder's or a happy-hour
 * notice's own `endsAt`).
 */
function contentEnd(row: PushNotificationRow, offer: OfferContent | undefined): Date | null {
  const own = typeof row.payload.endsAt === "string" ? new Date(row.payload.endsAt) : null;
  const ends = [offer?.endsAt ?? null, own].filter((d): d is Date => d !== null);
  return ends.length === 0 ? null : new Date(Math.min(...ends.map((d) => d.getTime())));
}

type Verdicts = {
  allowed: Set<string>;
  offers: Map<string, OfferContent>;
  announcements: Map<string, AnnouncementContent>;
};

/**
 * The rows (by notification id) that may still be pushed now: MUST 9's predicate at send time, grouped by shop and type
 * (one call writes one type for one shop), plus the content check for marketing.
 */
async function consented(
  tx: Transaction,
  rows: readonly PushNotificationRow[],
  now: Date,
): Promise<Verdicts> {
  const allowed = new Set<string>();
  const offerIds = rows
    .filter((r) => r.category === "marketing")
    .map(offerIdOf)
    .filter((id): id is string => id !== null);
  const offers = await offerContentById(SCOPE, tx, offerIds, now);
  const announcements = await announcementContentById(
    SCOPE,
    tx,
    rows
      .filter((r) => r.category === "marketing")
      .map(announcementIdOf)
      .filter((id): id is string => id !== null),
    now,
  );
  const groups = new Map<string, PushNotificationRow[]>();
  for (const row of rows) {
    const key = `${row.type}:${row.shopId ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    const [first] = group;
    const type = first ? typeOf(first) : null;
    if (!first || type === null) continue;
    const def = NOTIFICATION_TYPES[type];
    if (first.category !== def.category) continue;
    if (def.category === "transactional") {
      const ok = new Set(
        await transactionalPushRecipients(SCOPE, tx, {
          userIds: group.map((r) => r.userId),
          shopId: first.shopId,
          teamPush: def.teamPush,
        }),
      );
      for (const r of group) if (ok.has(r.userId)) allowed.add(r.id);
      continue;
    }
    // Marketing: the shop's plan (C-140), then each offer's own audience rule, then the members' consent.
    if (!first.shopId || !def.marketingCategory) continue;
    if (!(await marketingAllowed(SCOPE, tx, first.shopId, now))) continue;
    const byContent = new Map<string, { adultsOnly: boolean; members: PushNotificationRow[] }>();
    const add = (key: string, adultsOnly: boolean, r: PushNotificationRow): void => {
      const entry = byContent.get(key) ?? { adultsOnly, members: [] };
      entry.members.push(r);
      byContent.set(key, entry);
    };
    for (const r of group) {
      // P3-09: a happy-hour start notice is worth a push only until its window ends (held past it by quiet hours or
      // a retry → dropped; the inbox row stays). No 18+ rule: it names no offer.
      if (r.type === "happy_hour_started") {
        const end = contentEnd(r, undefined);
        if (end !== null && end > now) add(`happy_hour:${String(r.payload.noticeId)}`, false, r);
        continue;
      }
      // P3-12: a monthly recap names no offer, so it has no content to check (no 18+ rule); only the consent below.
      if (r.type === "monthly_recap") {
        add(`monthly_recap:${String(r.payload.month)}`, false, r);
        continue;
      }
      const announcementId = announcementIdOf(r);
      if (announcementId !== null) {
        // P3-C close security L4: the content must be this row's shop's own (a row naming another shop's → no push).
        const a = announcements.get(announcementId);
        if (a?.shopId === first.shopId) add(`announcement:${announcementId}`, a.adultsOnly, r);
        continue;
      }
      const offerId = offerIdOf(r);
      const offer = offerId ? offers.get(offerId) : undefined;
      const end = contentEnd(r, offer);
      if (!offerId || !offer?.live || offer.shopId !== first.shopId) continue;
      if (end !== null && end <= now) continue;
      add(`offer:${offerId}`, offer.adultsOnly, r);
    }
    for (const { adultsOnly, members } of byContent.values()) {
      const ok = new Set(
        await marketingPushRecipients(SCOPE, tx, {
          shopId: first.shopId,
          userIds: members.map((r) => r.userId),
          category: def.marketingCategory,
          adultsOnly,
        }),
      );
      for (const r of members) if (ok.has(r.userId)) allowed.add(r.id);
    }
  }
  return { allowed, offers, announcements };
}

/**
 * The row as its push should show it now: an announcement whose linked offer has stopped running since it was written
 * (e.g. overnight while held to 08:00) goes without the link, so it opens the shop (brief P3-08 edge case).
 */
function asPushedNow(
  row: PushNotificationRow,
  announcements: ReadonlyMap<string, AnnouncementContent>,
): PushNotificationRow {
  const id = announcementIdOf(row);
  if (id === null || !("offerId" in row.payload) || announcements.get(id)?.offerLive) return row;
  const { offerId: _gone, ...payload } = row.payload;
  return { ...row, payload };
}

/** Runs `fn` over `items`, at most `limit` at a time. */
async function inParallel<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

export async function deliverPush(
  job: PushJob,
  producer: TenantScope | null,
  deps: PushDeps = {},
): Promise<PushRunResult> {
  const clock = deps.now ?? (() => new Date());
  const transport = deps.transport ?? pushTransport();
  const origin = deps.origin ?? new URL(env().APP_URL).origin;
  const result: PushRunResult = {
    notifications: 0,
    sent: 0,
    gone: 0,
    failed: 0,
    dropped: 0,
    capped: 0,
    retrying: 0,
  };
  const rows = (
    await readNotificationsForPush(SCOPE, job.notificationIds, new Date(job.createdAt))
  ).filter((r) => producedBy(producer, r));
  result.notifications = rows.length;
  if (rows.length === 0) return result;
  const shops = await pushShopsById(
    SCOPE,
    rows.map((r) => r.shopId).filter((id): id is string => id !== null),
  );
  const countryOf = (r: PushNotificationRow): string | undefined =>
    r.shopId ? shops.get(r.shopId)?.country : undefined;
  // `notifyMarketing` writes one job per call, for one shop: this is that shop's clock. Were a job ever to name shops on
  // several clocks, it would wait until it is night at none of them.
  const clocks = new Set(rows.filter((r) => r.category === "marketing").map(countryOf));
  const holdForQuietHours = (now: Date): void => {
    const until = [...clocks]
      .filter((country) => inQuietHours(now, country))
      .map((country) => quietHoursEnd(now, country).getTime());
    if (until.length > 0)
      throw new JobDeferral(
        new Date(Math.max(...until)),
        "marketing push waits for the shop's 08:00 (quiet hours)",
      );
  };

  // 2. Plan: consent, content and cap now; delivery rows committed before any send.
  const planned = clock();
  holdForQuietHours(planned);
  await transaction(SCOPE, async (tx) => {
    const { allowed } = await consented(tx, rows, planned);
    const targets: { notificationId: string; userId: string }[] = [];
    for (const row of rows) {
      if (!allowed.has(row.id)) continue;
      if (row.category === "marketing" && row.shopId) {
        await lockPushCap(SCOPE, tx, row.userId); // rows come sorted by user id: no deadlock
        const admitted = await admitToPushCap(SCOPE, tx, {
          userId: row.userId,
          notificationId: row.id,
          shopId: row.shopId,
          now: planned,
        });
        if (!admitted) {
          result.capped += 1;
          continue;
        }
      }
      targets.push({ notificationId: row.id, userId: row.userId });
    }
    await insertPushDeliveries(SCOPE, tx, targets, planned);
  });

  // 3. Send, page by page, re-checking consent each page.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const refused = new Map<string, number>();
  let retryAt: Date | null = null;
  let after: string | null = null;
  // A worker that died holding a delivery's last attempt: that delivery has failed (it can't be claimed again).
  result.failed += await failExhaustedPushDeliveries(SCOPE, {
    notificationIds: rows.map((r) => r.id),
    now: clock(),
  });
  for (;;) {
    const now = clock();
    holdForQuietHours(now);
    const page = await pendingPushDeliveries(SCOPE, {
      notificationIds: rows.map((r) => r.id),
      after,
      limit: deps.pageSize ?? PUSH_PAGE,
      now,
    });
    if (page.length === 0) break;
    after = page.at(-1)?.id ?? null;
    const inPage = [...new Set(page.map((d) => d.notificationId))]
      .map((id) => byId.get(id))
      .filter((r): r is PushNotificationRow => r !== undefined);
    const { allowed, offers, announcements } = await transaction(SCOPE, (tx) =>
      consented(tx, inPage, now),
    );
    const messages = new Map<
      string,
      { body: string; ttl: number; urgency: PushUrgency; topic: string } | null
    >();
    for (const row of inPage) {
      const body = allowed.has(row.id)
        ? buildPushPayload(
            asPushedNow(row, announcements),
            {
              shopName: row.shopId ? (shops.get(row.shopId)?.name ?? null) : null,
              country: countryOf(row),
            },
            origin,
          )
        : null;
      const offerId = offerIdOf(row);
      const ttl = pushTtlSeconds({
        kind: row.category,
        now,
        contentEndsAt:
          row.category === "marketing"
            ? contentEnd(row, offerId ? offers.get(offerId) : undefined)
            : null,
        country: countryOf(row),
      });
      messages.set(
        row.id,
        body === null || ttl <= 0
          ? null
          : {
              body,
              ttl,
              urgency: row.category === "marketing" ? "low" : "normal",
              topic: pushTopic(row.id),
            },
      );
    }
    const drop = page.filter(
      (d) => !d.live || !pushEndpointAllowed(d.endpoint) || !messages.get(d.notificationId),
    );
    await dropPushDeliveries(
      SCOPE,
      drop.map((d) => d.id),
    );
    result.dropped += drop.length;
    const dropped = new Set(drop.map((d) => d.id));
    await inParallel(
      page.filter((d) => !dropped.has(d.id)),
      deps.concurrency ?? PUSH_CONCURRENCY,
      async (d) => {
        const msg = messages.get(d.notificationId);
        if (!msg) return;
        const started = clock();
        const mine = await claimPushDelivery(SCOPE, {
          id: d.id,
          attempts: d.attempts,
          until: new Date(started.getTime() + PUSH_LEASE_MS),
        });
        if (!mine) return; // another attempt holds it
        const outcome = await transport.send(
          { endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth },
          msg.body,
          { ttl: msg.ttl, urgency: msg.urgency, topic: msg.topic },
        );
        const answered = clock();
        const attempt = d.attempts + 1;
        const action = classifyPushOutcome(outcome, attempt, answered);
        switch (action.action) {
          case "sent":
            await settlePushDelivery(SCOPE, {
              id: d.id,
              attempts: attempt,
              status: "sent",
              sentAt: answered,
            });
            await touchPushSubscription(SCOPE, d.subscriptionId, answered);
            result.sent += 1;
            return;
          case "gone":
            await deletePushSubscription(SCOPE, d.subscriptionId);
            result.gone += 1;
            return;
          case "retry":
            await settlePushDelivery(SCOPE, { id: d.id, attempts: attempt, status: "pending" });
            result.retrying += 1;
            if (retryAt === null || action.at > retryAt) retryAt = action.at;
            return;
          case "failed":
            await settlePushDelivery(SCOPE, { id: d.id, attempts: attempt, status: "failed" });
            result.failed += 1;
            if (action.alert) refused.set(action.reason, (refused.get(action.reason) ?? 0) + 1);
            return;
        }
      },
    );
  }
  if (refused.size > 0)
    // A 403 usually means our VAPID key is wrong: every device would answer the same. Ids and counts only.
    opsAlert("push.refused", {
      notifications: rows.length,
      refused: Object.fromEntries(refused),
    });
  log().info({ job: "notifications:push", ...result }, "push fan-out done");
  // Retries, or deliveries another attempt still holds: come back then (each run re-checks everything).
  const held = await heldPushDeliveriesUntil(
    SCOPE,
    rows.map((r) => r.id),
    clock(),
  );
  const wake = [retryAt as Date | null, held]
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  if (wake) throw new JobDeferral(wake, "push retries pending");
  return result;
}
