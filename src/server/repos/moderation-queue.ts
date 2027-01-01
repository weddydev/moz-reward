import "server-only";
import { type SQL, sql } from "drizzle-orm";
import type {
  AppealStatus,
  ModerationAction,
  ModerationItemKind,
  ModerationItemStatus,
  ModerationSource,
  ReportReason,
  ReportStatus,
} from "@/lib/moderation/policy";
import type { Currency } from "@/lib/money";
import type { PageCursor } from "@/lib/page-cursor";
import type { UploadVariant } from "@/lib/uploads";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";
import { moderationItemShown } from "./review-wall";

/**
 * P4-04 step F (plan §4.2): the moderator's reads, all through RLS as the web role (DECISIONS 11 Dec step C (1)):
 * `*_admin_read` on the moderation tables, `listings_moderation_read` / `listing_photos_moderation_read`,
 * `offers_admin_read`, `private_offer_flags_admin_read`, `shops_admin_read`, `users_admin`, `customer_profiles_admin`,
 * and step F's `marketplace_sellers_moderation_read`, `feedback_moderation_read` (a reported row only) and
 * `uploads_moderation_read` (listing photos only). Every policy is admin Owner or Moderator (shops, users and profiles:
 * any admin; the service lets only those two in). The sealed phone is never selected (0122 column grant).
 */

const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
const toDateOrNull = (v: Date | string | null): Date | null => (v === null ? null : toDate(v));

/** What a queue row is about, in a few words: the listing's or offer's title, the seller's code, the shop. */
const TITLE: SQL = sql`CASE i.kind
    WHEN 'listing' THEN coalesce((SELECT l.title FROM public.listings l WHERE l.id = i.target_id),
                                 (SELECT s.title FROM public.moderation_snapshots s WHERE s.listing_id = i.target_id))
    WHEN 'offer' THEN (SELECT o.title FROM public.offers o WHERE o.id = i.target_id)
    WHEN 'private_offer_flag' THEN (SELECT o.title FROM public.offers o WHERE o.id = i.target_id)
    WHEN 'seller' THEN (SELECT 'Seller ' || ms.seller_code FROM public.marketplace_sellers ms
                         WHERE ms.user_id = i.target_id)
    WHEN 'feedback' THEN (SELECT 'Feedback for ' || sh.name FROM public.feedback f
                           JOIN public.shops sh ON sh.id = f.shop_id WHERE f.id = i.target_id)
  END`;

export type QueueRow = {
  id: string;
  kind: ModerationItemKind;
  source: ModerationSource;
  status: ModerationItemStatus;
  title: string | null;
  matchedTerms: string[];
  reports: number;
  openedAt: Date;
  slaDueAt: Date;
  decidedAt: Date | null;
  /** The sort time as Postgres printed it (the keyset cursor). */
  cursorAt: string;
};

/**
 * One page of the queue: open items by review due time (soonest first), or decided ones newest first; filters by
 * kind and "past the review time". `limit` rows (the caller asks for one more to know there's a next page).
 */
export async function listQueue(
  scope: AdminScope,
  tx: Transaction,
  q: {
    status: ModerationItemStatus;
    kind: ModerationItemKind | null;
    breached: boolean;
    after: PageCursor | null;
    limit: number;
  },
): Promise<QueueRow[]> {
  const open = q.status === "open";
  const sortCol = open ? sql`i.sla_due_at` : sql`i.decided_at`;
  const after = q.after
    ? open
      ? sql`AND (i.sla_due_at, i.id) > (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
      : sql`AND (i.decided_at, i.id) < (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
    : sql``;
  const order = open ? sql`i.sla_due_at ASC, i.id ASC` : sql`i.decided_at DESC, i.id DESC`;
  // admin-scope: the moderation queue (global moderation records; owner and moderator only, audited by the service).
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{
        id: string;
        kind: ModerationItemKind;
        source: ModerationSource;
        status: ModerationItemStatus;
        title: string | null;
        matched_terms: string[];
        reports: number;
        opened_at: Date | string;
        sla_due_at: Date | string;
        decided_at: Date | string | null;
        cursor_at: string;
      }>(sql`SELECT i.id, i.kind, i.source, i.status, ${TITLE} AS title, i.matched_terms,
                    (SELECT count(*)::int FROM public.moderation_reports r WHERE r.item_id = i.id) AS reports,
                    i.opened_at, i.sla_due_at, i.decided_at, ${sortCol}::text AS cursor_at
               FROM public.moderation_items i
              WHERE i.status = ${q.status}::moderation_item_status AND ${moderationItemShown}
                ${q.kind ? sql`AND i.kind = ${q.kind}::moderation_item_kind` : sql``}
                ${q.breached ? sql`AND i.sla_due_at < now()` : sql``}
                ${after}
              ORDER BY ${order}
              LIMIT ${q.limit}`),
    tx,
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    source: r.source,
    status: r.status,
    title: r.title,
    matchedTerms: r.matched_terms,
    reports: r.reports,
    openedAt: toDate(r.opened_at),
    slaDueAt: toDate(r.sla_due_at),
    decidedAt: toDateOrNull(r.decided_at),
    cursorAt: r.cursor_at,
  }));
}

/** The tab counts: open items, those past their review time, open appeals. */
export async function countQueue(
  scope: AdminScope,
  tx: Transaction,
): Promise<{ open: number; breached: number; appeals: number }> {
  // admin-scope: the moderation tabs' counts (global moderation records).
  const [row] = await withScope(
    scope,
    (db) =>
      db.execute<{ open: number; breached: number; appeals: number }>(sql`SELECT
        (SELECT count(*)::int FROM public.moderation_items i WHERE i.status = 'open' AND ${moderationItemShown}) AS open,
        (SELECT count(*)::int FROM public.moderation_items i
          WHERE i.status = 'open' AND i.sla_due_at < now() AND ${moderationItemShown}) AS breached,
        (SELECT count(*)::int FROM public.moderation_appeals WHERE status = 'open') AS appeals`),
    tx,
  );
  return row ?? { open: 0, breached: 0, appeals: 0 };
}

export type ItemRow = {
  id: string;
  kind: ModerationItemKind;
  targetId: string;
  subjectUserId: string | null;
  shopId: string | null;
  source: ModerationSource;
  status: ModerationItemStatus;
  matchedTerms: string[];
  openedAt: Date;
  slaDueAt: Date;
  decidedAt: Date | null;
  version: number;
};

export async function readItem(
  scope: AdminScope,
  tx: Transaction,
  itemId: string,
): Promise<ItemRow | null> {
  // admin-scope: one moderation item for its review page.
  const [r] = await withScope(
    scope,
    (db) =>
      db.execute<{
        id: string;
        kind: ModerationItemKind;
        target_id: string;
        subject_user_id: string | null;
        shop_id: string | null;
        source: ModerationSource;
        status: ModerationItemStatus;
        matched_terms: string[];
        opened_at: Date | string;
        sla_due_at: Date | string;
        decided_at: Date | string | null;
        version: number;
      }>(sql`SELECT id, kind, target_id, subject_user_id, shop_id, source, status, matched_terms, opened_at,
                    sla_due_at, decided_at, version
               FROM public.moderation_items WHERE id = ${itemId}::uuid`),
    tx,
  );
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    targetId: r.target_id,
    subjectUserId: r.subject_user_id,
    shopId: r.shop_id,
    source: r.source,
    status: r.status,
    matchedTerms: r.matched_terms,
    openedAt: toDate(r.opened_at),
    slaDueAt: toDate(r.sla_due_at),
    decidedAt: toDateOrNull(r.decided_at),
    version: r.version,
  };
}

export type ListingTarget = {
  kind: "listing";
  /** False when only the removal snapshot is left (the listing was purged 30 days after it ended). */
  live: boolean;
  status: string | null;
  title: string;
  description: string;
  pricePence: number | null;
  /** DI-03: the listing's own currency; null when it is gone. */
  currency: Currency | null;
  category: string | null;
  areaLabel: string | null;
  sellerType: string | null;
  businessName: string | null;
  createdAt: Date | null;
  expiresAt: Date | null;
  photoIds: string[];
};
export type OfferTarget = {
  kind: "offer";
  title: string;
  description: string;
  status: string;
  audience: string;
  shopName: string;
  endsAt: Date | null;
  /** Private offer flags on it (PRODUCT §16). */
  flags: number;
};
/** The note only: the rating isn't the moderator's business (COMPLIANCE §1 guard: only feedback code reads it). */
export type FeedbackTarget = {
  kind: "feedback";
  note: string | null;
  shopName: string;
  createdAt: Date;
};
export type SellerTarget = { kind: "seller" };
export type ItemTarget = ListingTarget | OfferTarget | FeedbackTarget | SellerTarget;

/** The thing the item is about, as the moderator needs to judge it (null when it no longer exists). */
export async function readTarget(
  scope: AdminScope,
  tx: Transaction,
  item: Pick<ItemRow, "kind" | "targetId">,
): Promise<ItemTarget | null> {
  // admin-scope: the reviewed item's own content (one listing, offer or feedback row), for its review page.
  return withScope(
    scope,
    async (db) => {
      if (item.kind === "seller") return { kind: "seller" } as const;
      if (item.kind === "listing") {
        const [l] = await db.execute<{
          status: string;
          title: string;
          description: string;
          price_pence: number;
          currency: Currency;
          category: string;
          area_label: string;
          seller_type: string;
          business_name: string | null;
          created_at: Date | string;
          expires_at: Date | string;
          photos: string[] | null;
        }>(sql`SELECT l.status, l.title, l.description, l.price_pence, l.currency, l.category, l.area_label, l.seller_type,
                      l.business_name, l.created_at, l.expires_at,
                      (SELECT array_agg(p.upload_id ORDER BY p.position) FROM public.listing_photos p
                        WHERE p.listing_id = l.id) AS photos
                 FROM public.listings l WHERE l.id = ${item.targetId}::uuid`);
        if (l)
          return {
            kind: "listing",
            live: true,
            status: l.status,
            title: l.title,
            description: l.description,
            pricePence: l.price_pence,
            currency: l.currency,
            category: l.category,
            areaLabel: l.area_label,
            sellerType: l.seller_type,
            businessName: l.business_name,
            createdAt: toDate(l.created_at),
            expiresAt: toDate(l.expires_at),
            photoIds: l.photos ?? [],
          };
        const [s] = await db.execute<{ title: string; description: string }>(
          sql`SELECT title, description FROM public.moderation_snapshots WHERE listing_id = ${item.targetId}::uuid`,
        );
        if (!s) return null;
        return {
          kind: "listing",
          live: false,
          status: "removed",
          title: s.title,
          description: s.description,
          pricePence: null,
          currency: null,
          category: null,
          areaLabel: null,
          sellerType: null,
          businessName: null,
          createdAt: null,
          expiresAt: null,
          photoIds: [],
        };
      }
      if (item.kind === "feedback") {
        const [f] = await db.execute<{
          note: string | null;
          shop_name: string;
          created_at: Date | string;
        }>(sql`SELECT f.note, sh.name AS shop_name, f.created_at
                 FROM public.feedback f JOIN public.shops sh ON sh.id = f.shop_id
                WHERE f.id = ${item.targetId}::uuid`);
        return f
          ? {
              kind: "feedback",
              note: f.note,
              shopName: f.shop_name,
              createdAt: toDate(f.created_at),
            }
          : null;
      }
      const [o] = await db.execute<{
        title: string;
        description: string;
        status: string;
        audience: string;
        shop_name: string;
        ends_at: Date | string | null;
        flags: number;
      }>(sql`SELECT o.title, o.description, o.status, o.audience, sh.name AS shop_name, o.ends_at,
                    (SELECT count(*)::int FROM public.private_offer_flags pf WHERE pf.offer_id = o.id) AS flags
               FROM public.offers o JOIN public.shops sh ON sh.id = o.shop_id
              WHERE o.id = ${item.targetId}::uuid`);
      return o
        ? {
            kind: "offer",
            title: o.title,
            description: o.description,
            status: o.status,
            audience: o.audience,
            shopName: o.shop_name,
            endsAt: toDateOrNull(o.ends_at),
            flags: o.flags,
          }
        : null;
    },
    tx,
  );
}

export type SellerCard = {
  userId: string;
  sellerCode: string | null;
  fullName: string | null;
  listingsPosted: number;
  activeStrikes: number;
  suspension: { automatic: boolean; since: Date } | null;
};

/** The seller a strike would land on: their code, name, strikes and suspension. */
export async function readSellerCard(
  scope: AdminScope,
  tx: Transaction,
  userId: string,
): Promise<SellerCard> {
  // admin-scope: the reviewed seller's marketplace standing (code, strikes, suspension), for the review page.
  const [r] = await withScope(
    scope,
    (db) =>
      db.execute<{
        seller_code: string | null;
        listings_posted: number | null;
        full_name: string | null;
        strikes: number;
        automatic: boolean | null;
        suspended_at: Date | string | null;
      }>(sql`SELECT ms.seller_code, ms.listings_posted,
                    (SELECT cp.full_name FROM public.customer_profiles cp
                      WHERE cp.user_id = ${userId}::uuid AND cp.erased_at IS NULL) AS full_name,
                    (SELECT count(*)::int FROM public.seller_strikes k
                      WHERE k.user_id = ${userId}::uuid AND k.revoked_at IS NULL) AS strikes,
                    su.automatic, su.suspended_at
               FROM (SELECT 1) one
               LEFT JOIN public.marketplace_sellers ms ON ms.user_id = ${userId}::uuid
               LEFT JOIN public.marketplace_suspensions su ON su.user_id = ${userId}::uuid`),
    tx,
  );
  return {
    userId,
    sellerCode: r?.seller_code ?? null,
    fullName: r?.full_name ?? null,
    listingsPosted: r?.listings_posted ?? 0,
    activeStrikes: r?.strikes ?? 0,
    suspension:
      r?.suspended_at != null
        ? { automatic: r.automatic === true, since: toDate(r.suspended_at) }
        : null,
  };
}

export type ReportRow = {
  id: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: Date;
  /** The reporter, for moderators only (to spot abuse); null once erased. */
  reporterId: string | null;
  reporterName: string | null;
  reporterMemberId: string | null;
  reporterShop: string | null;
};

export async function listReports(
  scope: AdminScope,
  tx: Transaction,
  itemId: string,
): Promise<ReportRow[]> {
  // admin-scope: the reports on one moderation item (reporter first name + member ID for moderators only, plan §4.2).
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{
        id: string;
        reason: ReportReason;
        details: string | null;
        status: ReportStatus;
        created_at: Date | string;
        reporter_id: string | null;
        full_name: string | null;
        member_id: string | null;
        shop_name: string | null;
      }>(sql`SELECT r.id, r.reason, r.details, r.status, r.created_at, r.reporter_id, cp.full_name, cp.member_id,
                    sh.name AS shop_name
               FROM public.moderation_reports r
               LEFT JOIN public.customer_profiles cp ON cp.user_id = r.reporter_id AND cp.erased_at IS NULL
               LEFT JOIN public.shops sh ON sh.id = r.reporter_shop_id
              WHERE r.item_id = ${itemId}::uuid
              ORDER BY r.created_at, r.id
              LIMIT 200`),
    tx,
  );
  return rows.map((r) => ({
    id: r.id,
    reason: r.reason,
    details: r.details,
    status: r.status,
    createdAt: toDate(r.created_at),
    reporterId: r.reporter_id,
    reporterName: r.full_name,
    reporterMemberId: r.member_id,
    reporterShop: r.shop_name,
  }));
}

export type HistoryRow = {
  id: string;
  action: ModerationAction;
  reason: string | null;
  soleModerator: boolean;
  createdAt: Date;
  actorName: string | null;
  appealStatus: AppealStatus | null;
};

/** Every action on the item, oldest first, with the moderator's name and the appeal's state. */
export async function listHistory(
  scope: AdminScope,
  tx: Transaction,
  itemId: string,
): Promise<HistoryRow[]> {
  // admin-scope: one moderation item's action history (append-only records).
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{
        id: string;
        action: ModerationAction;
        reason: string | null;
        sole_moderator: boolean;
        created_at: Date | string;
        actor_name: string | null;
        appeal_status: AppealStatus | null;
      }>(sql`SELECT a.id, a.action, a.reason, a.sole_moderator, a.created_at, u.name AS actor_name,
                    ap.status AS appeal_status
               FROM public.moderation_actions a
               LEFT JOIN public.users u ON u.id = a.actor_id
               LEFT JOIN public.moderation_appeals ap ON ap.action_id = a.id
              WHERE a.item_id = ${itemId}::uuid
              ORDER BY a.created_at, a.id`),
    tx,
  );
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    reason: r.reason,
    soleModerator: r.sole_moderator,
    createdAt: toDate(r.created_at),
    actorName: r.actor_name,
    appealStatus: r.appeal_status,
  }));
}

export type AppealRow = {
  id: string;
  text: string;
  status: AppealStatus;
  createdAt: Date;
  decidedAt: Date | null;
  actionId: string;
  action: ModerationAction;
  actionReason: string | null;
  actionAt: Date;
  /** The appealed decision is the viewer's own (another moderator should decide it, D5). */
  mine: boolean;
  actorName: string | null;
  itemId: string;
  itemKind: ModerationItemKind;
  title: string | null;
  cursorAt: string;
};

/** Open appeals oldest first, or decided ones newest first. */
export async function listAppeals(
  scope: AdminScope,
  tx: Transaction,
  q: { status: "open" | "decided"; after: PageCursor | null; limit: number },
): Promise<AppealRow[]> {
  const open = q.status === "open";
  const sortCol = open ? sql`ap.created_at` : sql`ap.decided_at`;
  const after = q.after
    ? open
      ? sql`AND (ap.created_at, ap.id) > (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
      : sql`AND (ap.decided_at, ap.id) < (${q.after.at}::timestamptz, ${q.after.id}::uuid)`
    : sql``;
  const order = open ? sql`ap.created_at ASC, ap.id ASC` : sql`ap.decided_at DESC, ap.id DESC`;
  // admin-scope: the appeals queue (global moderation records; owner and moderator only, audited by the service).
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{
        id: string;
        text: string;
        status: AppealStatus;
        created_at: Date | string;
        decided_at: Date | string | null;
        action_id: string;
        action: ModerationAction;
        action_reason: string | null;
        action_at: Date | string;
        mine: boolean;
        actor_name: string | null;
        item_id: string;
        kind: ModerationItemKind;
        title: string | null;
        cursor_at: string;
      }>(sql`SELECT ap.id, ap.text, ap.status, ap.created_at, ap.decided_at, a.id AS action_id, a.action,
                    a.reason AS action_reason, a.created_at AS action_at,
                    coalesce(a.actor_id = public.app_user_id(), false) AS mine, u.name AS actor_name,
                    i.id AS item_id, i.kind, ${TITLE} AS title, ${sortCol}::text AS cursor_at
               FROM public.moderation_appeals ap
               JOIN public.moderation_actions a ON a.id = ap.action_id
               JOIN public.moderation_items i ON i.id = a.item_id
               LEFT JOIN public.users u ON u.id = a.actor_id
              WHERE ${open ? sql`ap.status = 'open'` : sql`ap.status <> 'open'`}
                ${after}
              ORDER BY ${order}
              LIMIT ${q.limit}`),
    tx,
  );
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    status: r.status,
    createdAt: toDate(r.created_at),
    decidedAt: toDateOrNull(r.decided_at),
    actionId: r.action_id,
    action: r.action,
    actionReason: r.action_reason,
    actionAt: toDate(r.action_at),
    mine: r.mine,
    actorName: r.actor_name,
    itemId: r.item_id,
    itemKind: r.kind,
    title: r.title,
    cursorAt: r.cursor_at,
  }));
}

export type ModerationPhoto = { id: string; variants: UploadVariant[] };

/** A listing photo for the moderator's view (RLS `uploads_moderation_read`): ready, not released, on a listing. */
export async function readModerationPhoto(
  scope: AdminScope,
  uploadId: string,
): Promise<ModerationPhoto | null> {
  // admin-scope: one listing photo's private variants, for a moderator on the (audited) review page.
  const [r] = await withScope(scope, (db) =>
    db.execute<{ id: string; variants: UploadVariant[] | null }>(sql`SELECT u.id, u.variants
       FROM public.uploads u
      WHERE u.id = ${uploadId}::uuid AND u.purpose::text = 'listing' AND u.status = 'ready'
        AND u.released_at IS NULL
        AND EXISTS (SELECT 1 FROM public.listing_photos p WHERE p.upload_id = u.id)`),
  );
  return r ? { id: r.id, variants: r.variants ?? [] } : null;
}
