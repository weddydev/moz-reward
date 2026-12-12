import "server-only";
import type { ModerationItemKind } from "@/lib/moderation/policy";
import type { PageCursor } from "@/lib/page-cursor";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { adminRead } from "@/server/repos/_base";
import {
  type AppealRow,
  countQueue,
  type HistoryRow,
  type ItemRow,
  type ItemTarget,
  listAppeals,
  listHistory,
  listQueue,
  listReports,
  type QueueRow,
  readItem,
  readSellerCard,
  readTarget,
  type ReportRow,
  type SellerCard,
} from "@/server/repos/moderation-queue";

/**
 * P4-04 step F (plan §4.2): the moderator's queue, item and appeals reads. Admin Owner and Moderator only (the route
 * table and the RLS policies say the same); every page view is one `admin.read` audit row, as the other admin lists.
 */

const MODERATORS: readonly AdminScope["role"][] = ["owner", "moderator"];
export const QUEUE_PAGE_SIZE = 25;

function assertModerator(scope: AdminScope): void {
  if (!MODERATORS.includes(scope.role)) throw new AppError("FORBIDDEN");
}

export type QueueCounts = { open: number; breached: number; appeals: number };

/** The tab counts alone (the Live offers tab). */
export async function readQueueCounts(scope: AdminScope): Promise<QueueCounts> {
  assertModerator(scope);
  return adminRead(scope, { entity: "moderation_item", reason: "moderation.counts" }, (tx) =>
    countQueue(scope, tx),
  );
}

export type QueuePage = { items: QueueRow[]; counts: QueueCounts; next: PageCursor | null };

export async function readQueuePage(
  scope: AdminScope,
  q: {
    status: "open" | "decided";
    kind: ModerationItemKind | null;
    breached: boolean;
    after: PageCursor | null;
  },
): Promise<QueuePage> {
  assertModerator(scope);
  return adminRead(
    scope,
    { entity: "moderation_item", reason: `moderation.queue:${q.status}` },
    async (tx) => {
      const rows = await listQueue(scope, tx, { ...q, limit: QUEUE_PAGE_SIZE + 1 });
      const counts = await countQueue(scope, tx);
      const items = rows.slice(0, QUEUE_PAGE_SIZE);
      const last = items.at(-1);
      return {
        items,
        counts,
        next: rows.length > QUEUE_PAGE_SIZE && last ? { at: last.cursorAt, id: last.id } : null,
      };
    },
  );
}

export type ItemPage = {
  item: ItemRow;
  target: ItemTarget | null;
  seller: SellerCard | null;
  reports: ReportRow[];
  history: HistoryRow[];
  /** The viewer reported this item: another moderator decides it (the definer refuses too). */
  viewerReported: boolean;
};

export async function readItemPage(scope: AdminScope, itemId: string): Promise<ItemPage> {
  assertModerator(scope);
  return adminRead(
    scope,
    { entity: "moderation_item", entityId: itemId, reason: "moderation.item" },
    async (tx) => {
      const item = await readItem(scope, tx, itemId);
      if (!item) throw new AppError("NOT_FOUND");
      const [target, reports, history, seller] = [
        await readTarget(scope, tx, item),
        await listReports(scope, tx, item.id),
        await listHistory(scope, tx, item.id),
        item.subjectUserId ? await readSellerCard(scope, tx, item.subjectUserId) : null,
      ];
      return {
        item,
        target,
        seller,
        reports,
        history,
        viewerReported: reports.some((r) => r.reporterId === scope.userId),
      };
    },
  );
}

export type AppealsPage = { items: AppealRow[]; counts: QueueCounts; next: PageCursor | null };

export async function readAppealsPage(
  scope: AdminScope,
  q: { status: "open" | "decided"; after: PageCursor | null },
): Promise<AppealsPage> {
  assertModerator(scope);
  return adminRead(
    scope,
    { entity: "moderation_appeal", reason: `moderation.appeals:${q.status}` },
    async (tx) => {
      const rows = await listAppeals(scope, tx, { ...q, limit: QUEUE_PAGE_SIZE + 1 });
      const counts = await countQueue(scope, tx);
      const items = rows.slice(0, QUEUE_PAGE_SIZE);
      const last = items.at(-1);
      return {
        items,
        counts,
        next: rows.length > QUEUE_PAGE_SIZE && last ? { at: last.cursorAt, id: last.id } : null,
      };
    },
  );
}
