import "server-only";
export type { InboxItem, UnreadCounts } from "@/lib/notification-inbox";
import { z } from "zod";
import {
  INBOX_FILTERS,
  INBOX_PAGE_SIZE,
  INBOX_PATH,
  type InboxFilter,
  type InboxItem,
  plainReplyText,
  type UnreadCounts,
} from "@/lib/notification-inbox";
import { decodeCursor, encodeCursor } from "@/lib/page-cursor";
import type { CustomerScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { inboxGroupOf, inboxTypesFor } from "@/server/notifications/inbox";
import { notificationContent } from "@/server/notifications/push-payload";
import { NOTIFICATION_TYPES } from "@/server/notifications/types";
import { readOwnReplyBodies } from "@/server/repos/feedback";
import {
  countOwnUnreadByType,
  type InboxCursor,
  type InboxRow,
  inboxShops,
  listOwnInbox,
  markAllOwnNotificationsRead,
  markOwnNotificationRead,
  readOwnNotification,
} from "@/server/repos/notifications";

/**
 * The customer's notification inbox (P3-07; DESIGN §15 screen 13; security design MUST 14). Every read is the caller's
 * own rows (`user_id = scope.userId` on top of RLS). A row's title, body and path come from its type's copy (the same
 * function as its push, src/server/notifications/push-payload.ts); a `feedback_reply` shows the shop's reply text,
 * read from `feedback_replies` and made plain text (C-206). Nothing here is written while a page renders: reading a
 * row marks it only through the actions.
 */

/** The URL's query, checked: a filter from the enum (else All), a well-formed cursor, a uuid. Anything else is dropped. */
const searchSchema = z.object({
  filter: z.enum(INBOX_FILTERS).catch("all"),
  before: z.string().max(128).optional().catch(undefined),
  id: z.uuid().optional().catch(undefined),
});

const one = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

export function parseInboxSearch(query: Record<string, string | string[] | undefined>): {
  filter: InboxFilter;
  before: InboxCursor | null;
  id: string | null;
} {
  const parsed = searchSchema.parse({
    filter: one(query["filter"]),
    before: one(query["before"]),
    id: one(query["id"]),
  });
  return {
    filter: parsed.filter,
    before: decodeCursor(parsed.before),
    id: parsed.id?.toLowerCase() ?? null,
  };
}

const GENERIC = { title: "Moz Rewards", body: "You have a new notification.", path: INBOX_PATH };

const feedbackIdSchema = z.uuid();

/** A reply notice's feedback id, only when it is a uuid: one malformed payload must not break the whole inbox query. */
const feedbackIdOf = (r: InboxRow): string | null => {
  if (r.type !== "feedback_reply") return null;
  const parsed = feedbackIdSchema.safeParse(r.payload["feedbackId"]);
  return parsed.success ? parsed.data : null;
};

/**
 * P4-08 (M10): the Moz Rewards team's message to a shop shows in the inbox only (its push body is generic). Plain text
 * from the validated payload, through the same reply cleaner as a shop's reply; "" for any other row.
 */
const teamMessageOf = (r: InboxRow): string => {
  if (r.type !== "fraud_review") return "";
  const parsed = NOTIFICATION_TYPES.fraud_review.payload.safeParse(r.payload);
  return parsed.success ? plainReplyText(parsed.data.message) : "";
};

async function toItems(scope: CustomerScope, rows: readonly InboxRow[]): Promise<InboxItem[]> {
  const shopIds = [...new Set(rows.flatMap((r) => (r.shopId ? [r.shopId] : [])))];
  const replyIds = rows.flatMap((r) => {
    const id = feedbackIdOf(r);
    return id === null ? [] : [id];
  });
  const [shops, replies] = await Promise.all([
    inboxShops(scope, shopIds),
    readOwnReplyBodies(scope, replyIds),
  ]);
  const origin = new URL(env().APP_URL).origin;
  return rows.map((r) => {
    const shop = r.shopId ? shops.get(r.shopId) : undefined;
    const shopName = shop?.name ?? null;
    const country = shop?.country;
    const copy = notificationContent(r, { shopName, country }, origin) ?? GENERIC;
    const feedbackId = feedbackIdOf(r);
    const reply = feedbackId === null ? undefined : replies.get(feedbackId);
    const replyText = reply ? plainReplyText(reply) : "";
    return {
      id: r.id,
      type: r.type,
      group: inboxGroupOf(r.type),
      shopName,
      ...(country ? { country } : {}),
      title: copy.title,
      body: replyText || teamMessageOf(r) || copy.body,
      path: copy.path,
      createdAt: r.createdAt.toISOString(),
      unread: r.readAt === null,
    };
  });
}

/** The caller's unread notices, all and per chip. */
export async function countInboxUnread(scope: CustomerScope): Promise<UnreadCounts> {
  const counts: UnreadCounts = { all: 0, offers: 0, rewards: 0, shops: 0 };
  for (const { type, n } of await countOwnUnreadByType(scope)) {
    counts.all += n;
    const group = inboxGroupOf(type);
    if (group) counts[group] += n;
  }
  return counts;
}

/** One page of the inbox for a filter, its next cursor (encoded) and the unread counts. */
export async function loadInbox(
  scope: CustomerScope,
  query: { filter: InboxFilter; before: InboxCursor | null; limit?: number },
): Promise<{ items: InboxItem[]; next: string | null; unread: UnreadCounts }> {
  const [page, unread] = await Promise.all([
    listOwnInbox(scope, {
      types: inboxTypesFor(query.filter),
      before: query.before,
      limit: query.limit ?? INBOX_PAGE_SIZE,
    }),
    countInboxUnread(scope),
  ]);
  return {
    items: await toItems(scope, page.rows),
    next: page.next ? encodeCursor(page.next) : null,
    unread,
  };
}

/** One of the caller's own notices for the detail panel; null for an unknown id and for another user's (same 404). */
export async function loadInboxItem(scope: CustomerScope, id: string): Promise<InboxItem | null> {
  const row = await readOwnNotification(scope, id);
  return row ? ((await toItems(scope, [row]))[0] ?? null) : null;
}

export const NOTIFICATION_NOT_FOUND = "We couldn't find that notification.";

/** Marks one of the caller's notices read; NOT_FOUND for an unknown id and for another user's alike. */
export async function markNotificationRead(
  scope: CustomerScope,
  id: string,
): Promise<{ read: boolean }> {
  const outcome = await markOwnNotificationRead(scope, id);
  if (outcome === "missing") throw new AppError("NOT_FOUND", NOTIFICATION_NOT_FOUND);
  return { read: outcome === "read" };
}

/** "Mark all read": the caller's own unread rows only. */
export async function markAllNotificationsRead(scope: CustomerScope): Promise<{ marked: number }> {
  return { marked: await markAllOwnNotificationsRead(scope) };
}
