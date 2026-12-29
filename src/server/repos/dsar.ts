import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { redactFraudDetails } from "@/lib/dsar";
import { sellerDisplayName } from "@/lib/marketplace/listing-fields";
import { displayVariant, type UploadVariant } from "@/lib/uploads";
import type { SystemScope } from "@/server/authz/scope";
import { withScope } from "./_base";

/*
 * The DSAR export's sources (P2-13 step C, PRODUCT §17, COMPLIANCE §2.7; plan §5 [5][6]). Read by the worker
 * (system scope, moz_worker) for one user id taken from the request row, never from a caller.
 *
 * Every base table of the schema is either covered by a source (`tables`) or listed in `DSAR_EXCLUDED` with the
 * reason: the coverage test (tests/integration/dsar-export.test.ts) reads information_schema and fails on any table
 * in neither, so a table added later must take a side. Every source names its output columns, and none may be on
 * the column ban (`bannedColumn`: secrets, tokens, hashes, ciphertexts, storage keys).
 *
 * Other people's data is not disclosed [6]: a note, reveal, decision or ledger entry shows the shop's name and the
 * author's role in that shop ("owner" / "staff"), never who; a fraud flag's details keep only the rule's own
 * numbers. Open fraud flags are withheld (DPA 2018 Sch 2 para 2, crime prevention; DECISIONS 3 Dec).
 */

export type DsarRow = Record<string, unknown>;

export type DsarSource = {
  /** The CSV's name in the zip (`<category>.csv`) and the key in data.json. */
  category: string;
  /** The base tables this source covers (for the coverage test). */
  tables: readonly string[];
  /** The output columns, in CSV order; each row has exactly these keys. */
  columns: readonly string[];
  query: (userId: string) => SQL;
  /** Shapes a database row (decrypts, redacts); default: the row as read. */
  shape?: (row: DsarRow, ctx: ShapeContext) => DsarRow;
};

export type ShapeContext = { userId: string; openPhone: OpenPhone };

/** Opens a sealed phone number: a customer's own (`profile`, by user id) or a listing's contact number (P4-01). */
export type OpenPhone = (
  of: { kind: "profile" | "listing"; id: string },
  sealed: { ciphertext: string; keyId: string },
) => string;

const UNREADABLE = "(could not be read; ask us and we will look into it)";

function openOrSay(open: () => string): string {
  try {
    return open();
  } catch {
    return UNREADABLE;
  }
}

/** The role of the team member `col` names in the row's shop, never who they are. */
const roleOf = (shopCol: SQL, userCol: SQL, userId: string): SQL =>
  sql`CASE WHEN ${userCol} IS NULL THEN NULL WHEN ${userCol} = ${userId}::uuid THEN 'you'
       ELSE coalesce((SELECT ss.role::text FROM public.shop_staff ss
                       WHERE ss.shop_id = ${shopCol} AND ss.user_id = ${userCol} LIMIT 1), 'Moz Rewards') END`;

/** The user's memberships (every shop, left ones included). */
const myMemberships = (userId: string): SQL =>
  sql`SELECT m.id FROM public.memberships m WHERE m.user_id = ${userId}::uuid`;

/**
 * The zip path of a listing photo (P4-01 step F): the listing's place in the export (oldest first, as in
 * `marketplace_listings`) and the photo's place in the listing, both from 1; no internal id.
 */
export function listingPhotoPath(listing: number, photo: number, format: string): string {
  return `files/listing-photos/listing-${String(listing)}-photo-${String(photo)}.${format}`;
}

/** A listing photo as the export query returns it: its position and its ready upload's variants. */
type ListingPhotoRef = { position: number; variants: UploadVariant[] | null };

/** A revealed listing purged since (C-215: the reveal log outlives it). */
const LISTING_GONE = "A listing that has ended";

/** The listing's place among the seller's listings in the export's order (oldest first). */
const LISTING_NUMBER = sql`row_number() OVER (ORDER BY l.created_at, l.id)`;

/** A listing's photos with stored files (ready uploads only), by position, as JSON. */
const listingPhotoFiles = (listingId: SQL): SQL => sql`
  SELECT json_agg(json_build_object('position', p.position, 'variants', u.variants) ORDER BY p.position)
    FROM public.listing_photos p JOIN public.uploads u ON u.id = p.upload_id AND u.status = 'ready'
   WHERE p.listing_id = ${listingId}`;

/** The stored file (display variant) and zip path of each of a listing's photos. */
function listingPhotoFilesOf(
  listing: number,
  photos: readonly ListingPhotoRef[] | null,
): DsarFile[] {
  const files: DsarFile[] = [];
  for (const [i, ref] of (photos ?? []).entries()) {
    const v = displayVariant(ref.variants ?? []);
    if (v) files.push({ key: v.key, path: listingPhotoPath(listing, i + 1, v.format) });
  }
  return files;
}

export const DSAR_SOURCES: readonly DsarSource[] = [
  {
    category: "profile",
    tables: ["users", "customer_profiles"],
    columns: [
      "name",
      "email",
      "email_verified",
      "picture",
      "two_factor_enabled",
      "account_created_at",
      "blocked_at",
      "full_name",
      "phone",
      "birthday_day",
      "birthday_month",
      "member_id",
      "sound_on",
      "reduce_motion",
      "adult_confirmed",
      "adult_confirmed_at",
      "age_declared_at",
      "terms_version",
      "terms_agreed_at",
      "profile_created_at",
    ],
    query: (userId) => sql`
      SELECT u.name, u.email, u.email_verified, u.image AS picture, u.two_factor_enabled,
             u.created_at AS account_created_at, u.blocked_at,
             p.full_name, p.phone_enc, p.phone_key_id, p.birthday_day, p.birthday_month, p.member_id,
             p.sound_on, p.reduce_motion, p.is_adult_confirmed AS adult_confirmed, p.adult_confirmed_at,
             p.age_declared_at, p.terms_version, p.terms_agreed_at, p.created_at AS profile_created_at
        FROM public.users u LEFT JOIN public.customer_profiles p ON p.user_id = u.id
       WHERE u.id = ${userId}::uuid`,
    shape: (row: DsarRow, { userId, openPhone }: ShapeContext): DsarRow => {
      const { phone_enc: enc, phone_key_id: keyId, ...rest } = row;
      const phone =
        typeof enc === "string" && typeof keyId === "string"
          ? openOrSay(() => openPhone({ kind: "profile", id: userId }, { ciphertext: enc, keyId }))
          : null;
      return { ...rest, phone };
    },
  },
  {
    category: "sign_in_methods",
    tables: ["accounts", "passkeys"],
    columns: ["method", "name", "device_type", "backed_up", "created_at"],
    // The worker holds no grant on the identity tables: a definer reads the safe columns (0072).
    query: (userId) => sql`SELECT * FROM public.dsar_sign_in_methods(${userId}::uuid)`,
  },
  {
    category: "devices",
    tables: ["sessions"],
    columns: ["signed_in_at", "expires_at", "ip_address", "user_agent"],
    query: (userId) => sql`SELECT * FROM public.dsar_devices(${userId}::uuid)`,
  },
  {
    category: "teams",
    tables: ["shop_staff"],
    columns: ["shop", "role", "active", "per_award_limit", "can_reveal_phone", "since"],
    query: (userId) => sql`
      SELECT sh.name AS shop, ss.role, ss.active, ss.per_award_limit, ss.can_reveal_phone, ss.created_at AS since
        FROM public.shop_staff ss JOIN public.shops sh ON sh.id = ss.shop_id
       WHERE ss.user_id = ${userId}::uuid ORDER BY ss.created_at`,
  },
  {
    category: "memberships",
    tables: ["memberships"],
    columns: [
      "membership_id",
      "shop",
      "joined_at",
      "left_at",
      "muted",
      "marketing_opt_in",
      "visits",
      "last_visit_at",
      "gold_towards_ingot",
      "ingots_completed",
      "ingot_started_at",
      "milestones_reached",
      "gold_shortfall",
      "tier",
      "streak_weeks",
      "streak_last_week_start",
    ],
    query: (userId) => sql`
      SELECT m.id AS membership_id, sh.name AS shop, m.joined_at, m.left_at, m.muted, m.marketing_opt_in,
             m.purchase_count AS visits, m.last_visit_at, m.progress_gold AS gold_towards_ingot,
             m.ingots_completed, m.ingot_started_at, m.milestones_reached, m.gold_shortfall, m.tier,
             m.streak_weeks, m.streak_last_week_start
        FROM public.memberships m JOIN public.shops sh ON sh.id = m.shop_id
       WHERE m.user_id = ${userId}::uuid ORDER BY m.joined_at`,
  },
  {
    category: "consents",
    tables: ["marketing_consents"],
    columns: ["shop", "opted_in", "how", "by", "wording_version", "at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, c.opted_in, c.source AS how,
             ${roleOf(sql`c.shop_id`, sql`c.actor_id`, userId)} AS by, c.wording_version, c.created_at AS at
        FROM public.marketing_consents c JOIN public.shops sh ON sh.id = c.shop_id
       WHERE c.user_id = ${userId}::uuid ORDER BY c.created_at, c.id`,
  },
  {
    // P3-07 (MUST 15): every global category change, with its wording version.
    category: "notification_categories",
    tables: ["notification_category_consents", "notification_preferences"],
    columns: ["category", "enabled", "wording_version", "at", "current"],
    query: (userId) => sql`
      SELECT k.category, k.enabled, k.wording_version, k.created_at AS at,
             coalesce((SELECT CASE k.category WHEN 'offers' THEN p.offers WHEN 'rewards' THEN p.rewards
                                ELSE p.reminders END
                         FROM public.notification_preferences p WHERE p.user_id = k.user_id), true) AS current
        FROM public.notification_category_consents k
       WHERE k.user_id = ${userId}::uuid ORDER BY k.created_at, k.id`,
  },
  {
    // P3-07 (MUST 5): the devices that get push, by push service only (never the endpoint or its keys).
    category: "push_devices",
    tables: ["push_subscriptions"],
    columns: ["push_service", "added_at", "last_used_at"],
    query: (userId) => sql`
      SELECT split_part(split_part(ps.endpoint, '://', 2), '/', 1) AS push_service,
             ps.created_at AS added_at, ps.last_used_at
        FROM public.push_subscriptions ps
       WHERE ps.user_id = ${userId}::uuid ORDER BY ps.created_at, ps.id`,
  },
  {
    category: "ledger",
    tables: ["ledger_entries"],
    columns: [
      "shop",
      "membership_id",
      "type",
      "gold",
      "programme_version",
      "receipt_id",
      "by",
      "at",
    ],
    query: (userId) => sql`
      SELECT sh.name AS shop, l.membership_id, l.type, l.points AS gold, l.program_version AS programme_version,
             l.receipt_id, ${roleOf(sql`l.shop_id`, sql`l.created_by`, userId)} AS by, l.created_at AS at
        FROM public.ledger_entries l JOIN public.shops sh ON sh.id = l.shop_id
       WHERE l.membership_id IN (${myMemberships(userId)}) ORDER BY l.created_at, l.id`,
  },
  {
    category: "requests",
    tables: ["point_requests"],
    columns: [
      "request_id",
      "shop",
      "status",
      "source",
      "requested_at",
      "decided_at",
      "decided_by",
      "amount_pence",
      "items",
      "gold_awarded",
      "reject_reason",
      "shop_note",
      "seen_at",
    ],
    query: (userId) => sql`
      SELECT r.id AS request_id, sh.name AS shop, r.status, r.source, r.requested_at, r.decided_at,
             ${roleOf(sql`r.shop_id`, sql`r.decided_by`, userId)} AS decided_by, r.amount_pence, r.items,
             r.award_gold AS gold_awarded, r.reject_reason, r.reject_note AS shop_note, r.seen_at
        FROM public.point_requests r JOIN public.shops sh ON sh.id = r.shop_id
       WHERE r.user_id = ${userId}::uuid ORDER BY r.requested_at, r.id`,
  },
  {
    category: "receipts",
    tables: ["receipts"],
    columns: ["receipt_id", "shop", "number", "request_id", "details", "issued_at", "pdf_file"],
    query: (userId) => sql`
      SELECT r.id AS receipt_id, sh.name AS shop, sh.slug, r.number, r.request_id, r.data AS details,
             r.created_at AS issued_at, r.pdf_key
        FROM public.receipts r JOIN public.shops sh ON sh.id = r.shop_id
       WHERE r.membership_id IN (${myMemberships(userId)}) ORDER BY r.created_at, r.id`,
    shape: ({ pdf_key: pdfKey, slug, ...row }: DsarRow): DsarRow => ({
      ...row,
      pdf_file:
        typeof pdfKey === "string" ? receiptPdfPath(String(slug), Number(row.number)) : null,
    }),
  },
  {
    category: "receipt_photos",
    tables: ["uploads"],
    columns: ["shop", "receipt_number", "content_type", "attached_at", "file"],
    query: (userId) => sql`
      SELECT sh.name AS shop, sh.slug, r.number AS receipt_number, u.content_type, u.attached_at, u.variants
        FROM public.receipts r JOIN public.shops sh ON sh.id = r.shop_id
        JOIN public.uploads u ON u.id = r.photo_upload_id
       WHERE r.membership_id IN (${myMemberships(userId)}) AND u.status = 'ready'
       ORDER BY r.created_at, r.id`,
    shape: ({ variants, slug, ...row }: DsarRow): DsarRow => {
      const v = displayVariant(Array.isArray(variants) ? (variants as UploadVariant[]) : []);
      return {
        ...row,
        file: v ? receiptPhotoPath(String(slug), Number(row.receipt_number), v.format) : null,
      };
    },
  },
  {
    category: "rewards",
    tables: ["rewards"],
    columns: [
      "reward_id",
      "shop",
      "kind",
      "label",
      "ingot_number",
      "milestone_percent",
      "rewards_version",
      "mystery",
      "unlocked_at",
      "redeemed_at",
      "expires_at",
    ],
    query: (userId) => sql`
      SELECT w.id AS reward_id, sh.name AS shop, w.kind, w.label, w.ingot_number, w.milestone_percent,
             w.rewards_version, w.is_mystery AS mystery, w.unlocked_at, w.redeemed_at, w.expires_at
        FROM public.rewards w JOIN public.shops sh ON sh.id = w.shop_id
       WHERE w.membership_id IN (${myMemberships(userId)}) ORDER BY w.unlocked_at, w.id`,
  },
  {
    category: "redemptions",
    tables: ["redemption_codes"],
    columns: [
      "shop",
      "reward_id",
      "status",
      "created_at",
      "expires_at",
      "confirmed_at",
      "confirmed_by",
      "voided_at",
      "void_reason",
    ],
    query: (userId) => sql`
      SELECT sh.name AS shop, c.reward_id, c.status, c.created_at, c.expires_at, c.confirmed_at,
             ${roleOf(sql`c.shop_id`, sql`c.confirmed_by`, userId)} AS confirmed_by, c.voided_at, c.void_reason
        FROM public.redemption_codes c JOIN public.shops sh ON sh.id = c.shop_id
       WHERE c.membership_id IN (${myMemberships(userId)}) ORDER BY c.created_at, c.id`,
  },
  {
    category: "expiry_notices",
    tables: ["points_expiry_warnings"],
    columns: ["shop", "gold_expires_at", "days_before", "sent_at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, w.expires_at AS gold_expires_at, w.days_before, w.sent_at
        FROM public.points_expiry_warnings w JOIN public.memberships m ON m.id = w.membership_id
        JOIN public.shops sh ON sh.id = m.shop_id
       WHERE m.user_id = ${userId}::uuid ORDER BY w.sent_at, w.id`,
  },
  {
    category: "notifications",
    tables: ["notifications"],
    columns: ["shop", "type", "category", "content", "read_at", "sent_at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, n.type, n.category, n.payload AS content, n.read_at, n.created_at AS sent_at
        FROM public.notifications n LEFT JOIN public.shops sh ON sh.id = n.shop_id
       WHERE n.user_id = ${userId}::uuid ORDER BY n.created_at, n.id`,
  },
  {
    // P4-08 (S7): closed flags about the requester, as the customer (`subject_user_id`) or as the team member
    // (`staff_user_id`), plus a referral's flags for the member who referred (P3-11). No party column leaves and
    // `redactFraudDetails` drops every id in the details, so neither side's export names the other. Open flags are
    // withheld (DPA 2018 Sch 2 para 2).
    category: "fraud_checks",
    tables: ["fraud_flags"],
    columns: ["shop", "receipt_number", "rule", "your_part", "outcome", "details", "raised_at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, r.number AS receipt_number, f.rule,
             CASE WHEN f.staff_user_id = ${userId}::uuid AND f.subject_user_id IS DISTINCT FROM ${userId}::uuid
                  THEN 'team member' ELSE 'customer' END AS your_part,
             f.status AS outcome, f.details, f.created_at AS raised_at
        FROM public.fraud_flags f
        LEFT JOIN public.shops sh ON sh.id = f.shop_id
        LEFT JOIN public.receipts r ON f.entity = 'receipt' AND r.id = f.entity_id
       WHERE f.status <> 'open'
         AND (f.subject_user_id = ${userId}::uuid OR f.staff_user_id = ${userId}::uuid
              OR (f.entity = 'referral' AND EXISTS (
                    SELECT 1 FROM public.referrals x
                     WHERE x.id = f.entity_id AND x.referrer_membership_id IN (${myMemberships(userId)}))))
       ORDER BY f.created_at, f.id`,
    shape: (row: DsarRow): DsarRow => ({ ...row, details: redactFraudDetails(row.details) }),
  },
  {
    // P4-08 (C-102, S7): the device signals kept about the account, as browser family and when first and last seen;
    // the IP and fingerprint hashes are withheld (DPA 2018 Sch 2 para 2, fraud prevention; DSAR_AND_ERASURE.md).
    category: "device_signals",
    tables: ["device_signals"],
    columns: ["browser", "first_seen_at", "last_seen_at"],
    query: (userId) => sql`
      SELECT d.browser, d.first_seen_at, d.last_seen_at
        FROM public.device_signals d WHERE d.user_id = ${userId}::uuid ORDER BY d.first_seen_at, d.id`,
  },
  {
    category: "shop_notes",
    tables: ["member_notes"],
    columns: ["shop", "note", "written_by", "updated_at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, n.body AS note, ${roleOf(sql`n.shop_id`, sql`n.updated_by`, userId)} AS written_by,
             n.updated_at
        FROM public.member_notes n JOIN public.shops sh ON sh.id = n.shop_id
       WHERE n.member_user_id = ${userId}::uuid ORDER BY n.updated_at`,
  },
  {
    category: "phone_number_views",
    tables: ["phone_reveals"],
    columns: ["shop", "viewed_by", "viewed_at"],
    query: (userId) => sql`
      SELECT sh.name AS shop, ${roleOf(sql`v.shop_id`, sql`v.revealed_by`, userId)} AS viewed_by,
             v.revealed_at AS viewed_at
        FROM public.phone_reveals v JOIN public.shops sh ON sh.id = v.shop_id
       WHERE v.member_user_id = ${userId}::uuid ORDER BY v.revealed_at, v.id`,
  },
  {
    category: "shop_insights",
    tables: ["top_spender_snapshots"],
    columns: ["shop", "listed_as", "as_of"],
    query: (userId) => sql`
      SELECT sh.name AS shop, 'Top 10% by spend (90 days)' AS listed_as, t.as_of
        FROM public.top_spender_snapshots t JOIN public.memberships m ON m.id = ANY (t.membership_ids)
        JOIN public.shops sh ON sh.id = t.shop_id
       WHERE m.user_id = ${userId}::uuid ORDER BY t.as_of`,
  },
  {
    category: "account_blocks",
    tables: ["account_blocks"],
    columns: ["blocked_at", "reason", "unblocked_at", "unblock_reason"],
    query: (userId) => sql`
      SELECT b.blocked_at, b.reason, b.unblocked_at, b.unblock_reason
        FROM public.account_blocks b WHERE b.user_id = ${userId}::uuid ORDER BY b.blocked_at`,
  },
  {
    category: "data_requests",
    tables: ["data_requests"],
    columns: ["kind", "asked_by", "requested_at", "due_at", "status", "finished_at"],
    query: (userId) => sql`
      SELECT d.kind, CASE d.source WHEN 'self' THEN 'you' WHEN 'admin' THEN 'Moz Rewards support'
                                   ELSE 'Moz Rewards (retention)' END AS asked_by,
             d.requested_at, d.due_at, d.status, d.finished_at
        FROM public.data_requests d WHERE d.user_id = ${userId}::uuid ORDER BY d.requested_at, d.id`,
  },
  {
    // P5-01 (C-314): the customer's data protection complaints with their text while it exists (erasure removes it);
    // never who handled them.
    category: "complaints",
    tables: ["data_complaints"],
    columns: [
      "reference",
      "about",
      "details",
      "status",
      "made_at",
      "ack_due_at",
      "acknowledged_at",
      "closed_at",
    ],
    query: (userId) => sql`
      SELECT upper(right(replace(c.id::text, '-', ''), 8)) AS reference, c.about, c.details, c.status,
             c.created_at AS made_at, c.ack_due_at, c.acknowledged_at, c.closed_at
        FROM public.data_complaints c WHERE c.user_id = ${userId}::uuid ORDER BY c.created_at, c.id`,
  },
  {
    // P2-13 step D: requests to move the account to a new login email (the address masked; who acted as a role).
    category: "account_recoveries",
    tables: ["account_recoveries"],
    columns: [
      "new_address",
      "opened_at",
      "new_address_confirmed_at",
      "approved_at",
      "changes_at",
      "status",
      "cancelled_at",
      "cancelled_by",
      "completed_at",
    ],
    query: (userId) => sql`
      SELECT r.new_email_masked AS new_address, r.opened_at, r.new_email_confirmed_at AS new_address_confirmed_at,
             r.approved_at, r.hold_until AS changes_at, r.status, r.cancelled_at,
             CASE WHEN r.cancel_source IS NULL THEN NULL
                  WHEN r.cancel_source = 'customer' THEN 'you'
                  WHEN r.cancel_source = 'old_email' THEN 'the link sent to your old address'
                  WHEN r.cancel_source = 'admin' THEN 'Moz Rewards support'
                  ELSE 'Moz Rewards' END AS cancelled_by,
             r.completed_at
        FROM public.account_recoveries r WHERE r.user_id = ${userId}::uuid ORDER BY r.opened_at, r.id`,
  },
  {
    // P3-05 (lane A's carry to P2-13): the offers the customer bookmarked; the offer and shop by name.
    category: "saved_offers",
    tables: ["saved_offers"],
    columns: ["shop", "offer", "saved_at"],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, o.title AS offer, so.created_at AS saved_at
        FROM public.saved_offers so
        JOIN public.offers o ON o.id = so.offer_id
        JOIN public.shops s ON s.id = o.shop_id
       WHERE so.user_id = ${userId}::uuid ORDER BY so.created_at, so.offer_id`,
  },
  {
    // C-204 (P3-06): the offers the customer claimed; the confirming team member by role only. Each claim's code is in
    // redemptions.
    category: "offer_claims",
    tables: ["offer_claims"],
    columns: ["shop", "offer", "claim_number", "claimed_at", "confirmed_at", "confirmed_by"],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, o.title AS offer, c.seq AS claim_number,
             c.created_at AS claimed_at, c.confirmed_at,
             ${roleOf(sql`c.shop_id`, sql`c.confirmed_by`, userId)} AS confirmed_by
        FROM public.offer_claims c
        JOIN public.offers o ON o.id = c.offer_id
        JOIN public.shops s ON s.id = c.shop_id
       WHERE c.membership_id IN (${myMemberships(userId)}) ORDER BY c.created_at, c.id`,
  },
  {
    // C-204 (P3-06): the private offers a shop sent the customer, their answer, and (P3-01) when one was flagged for
    // review because it followed their feedback.
    category: "private_offers",
    tables: ["private_offers", "private_offer_flags"],
    columns: ["shop", "offer", "status", "received_at", "answered_at", "flagged_for_review_at"],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, o.title AS offer, p.status, p.created_at AS received_at,
             p.decided_at AS answered_at, fl.created_at AS flagged_for_review_at
        FROM public.private_offers p
        LEFT JOIN public.private_offer_flags fl
          ON fl.offer_id = p.offer_id AND fl.membership_id = p.membership_id
        JOIN public.offers o ON o.id = p.offer_id
        JOIN public.shops s ON s.id = p.shop_id
       WHERE p.membership_id IN (${myMemberships(userId)}) ORDER BY p.created_at, p.offer_id`,
  },
  {
    // P3-01: the private feedback the customer sent to a shop, in their own words, and (P3-03) the shop's reply.
    category: "feedback",
    tables: ["feedback", "feedback_replies"],
    columns: [
      "shop",
      "receipt_number",
      "stars",
      "what_stood_out",
      "note",
      "ai_help_used",
      "sent_at",
      "shop_reply",
      "replied_at",
    ],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, r.number AS receipt_number, f.stars,
             (SELECT string_agg(c.chip->>'label', ', ' ORDER BY c.ord)
                FROM jsonb_array_elements(f.chips) WITH ORDINALITY c(chip, ord)) AS what_stood_out,
             f.note, f.ai_used AS ai_help_used, f.created_at AS sent_at,
             fr.body AS shop_reply, fr.created_at AS replied_at
        FROM public.feedback f
        LEFT JOIN public.feedback_replies fr ON fr.feedback_id = f.id
        JOIN public.shops s ON s.id = f.shop_id
        LEFT JOIN public.receipts r ON r.id = f.receipt_id
       WHERE f.membership_id IN (${myMemberships(userId)}) ORDER BY f.created_at, f.id`,
  },
  {
    // P3-12: the customer's monthly recaps (their own numbers across shops; the favourite shop as named at the time).
    category: "monthly_recaps",
    tables: ["monthly_recaps"],
    columns: ["month", "visits", "gold_earned", "ingots_filled", "favourite_shop", "made_at"],
    query: (userId) => sql`
      SELECT r.month, r.visits, r.gold AS gold_earned, r.ingots AS ingots_filled,
             r.favourite_shop_name AS favourite_shop, r.created_at AS made_at
        FROM public.monthly_recaps r
       WHERE r.user_id = ${userId}::uuid ORDER BY r.month, r.id`,
  },
  {
    // P3-10: the birthday and win-back drafts a shop's inbox held for the customer, and what the owner did with each
    // (a sent one is also in private_offers).
    category: "suggestions",
    tables: ["suggestions"],
    columns: ["shop", "kind", "for_date", "status", "offer", "made_at", "decided_at"],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, g.kind, g.cycle AS for_date, g.status, g.title AS offer,
             g.created_at AS made_at, g.decided_at
        FROM public.suggestions g
        JOIN public.shops s ON s.id = g.shop_id
       WHERE g.membership_id IN (${myMemberships(userId)}) ORDER BY g.created_at, g.id`,
  },
  {
    // P3-11: the friends the customer referred to a shop and who referred them, with the bonus each referral paid
    // them (never the other member's identity). A referral the device screen stopped reads `not_eligible`.
    category: "referrals",
    tables: ["referrals"],
    columns: ["shop", "role", "status", "your_bonus_gold", "started_at", "decided_at"],
    query: (userId) => sql`
      SELECT shop, role, status, your_bonus_gold, started_at, decided_at FROM (
        SELECT coalesce(s.trading_name, s.name) AS shop, 'you referred a friend' AS role,
               CASE f.status WHEN 'rejected' THEN 'not_eligible' ELSE f.status END AS status,
               f.referrer_gold AS your_bonus_gold, f.created_at AS started_at, f.decided_at, f.id
          FROM public.referrals f JOIN public.shops s ON s.id = f.shop_id
         WHERE f.referrer_membership_id IN (${myMemberships(userId)})
        UNION ALL
        SELECT coalesce(s.trading_name, s.name), 'a friend referred you',
               CASE f.status WHEN 'rejected' THEN 'not_eligible' ELSE f.status END,
               f.referee_gold, f.created_at, f.decided_at, f.id
          FROM public.referrals f JOIN public.shops s ON s.id = f.shop_id
         WHERE f.referee_membership_id IN (${myMemberships(userId)})
      ) x ORDER BY started_at, id`,
  },
  {
    // P3-11: the customer's own invite codes (one per shop they shared from).
    category: "invite_codes",
    tables: ["referral_codes"],
    columns: ["shop", "invite_code", "created_at"],
    query: (userId) => sql`
      SELECT coalesce(s.trading_name, s.name) AS shop, c.code AS invite_code, c.created_at
        FROM public.referral_codes c JOIN public.shops s ON s.id = c.shop_id
       WHERE c.membership_id IN (${myMemberships(userId)}) ORDER BY c.created_at, c.id`,
  },
  {
    // P4-07: the player's board choice, anonymous handle and best score (Stack the Gold).
    category: "game",
    tables: ["game_profiles"],
    columns: ["shown_on_leaderboards", "opted_in_at", "handle", "best_score"],
    query: (userId) => sql`
      SELECT p.board_opt_in AS shown_on_leaderboards, p.opted_in_at, 'Stacker ' || p.handle AS handle,
             p.best_score
        FROM public.game_profiles p WHERE p.user_id = ${userId}::uuid`,
  },
  {
    // P4-07: each game the server issued: when, for which shop (none = practice), the score, the outcome and the
    // bonus. A rejected game shows its status only, never the reason (design check SHOULD 4); no other player's data.
    category: "game_sessions",
    tables: ["game_sessions"],
    columns: ["started_at", "shop", "status", "score", "bonus"],
    query: (userId) => sql`
      SELECT g.started_at, coalesce(s.trading_name, s.name) AS shop, g.status,
             CASE WHEN g.status = 'scored' THEN g.score END AS score,
             CASE g.reward_status WHEN 'pending' THEN 'on its way' WHEN 'paid' THEN g.bonus_gold || ' gold'
                                  WHEN 'refused' THEN 'not paid' END AS bonus
        FROM public.game_sessions g LEFT JOIN public.shops s ON s.id = g.shop_id
       WHERE g.user_id = ${userId}::uuid ORDER BY g.started_at, g.id`,
  },
  {
    // P4-01: the customer's marketplace listings, every status, with the contact number opened for them and the zip
    // paths of their photos (the files themselves come from `readDsarFiles`, numbered the same way).
    category: "marketplace_listings",
    tables: ["listings", "listing_photos"],
    columns: [
      "title",
      "description",
      "price_pence",
      "currency",
      "category",
      "area",
      "seller_type",
      "business_name",
      "business_address",
      "contact_phone",
      "number_hidden",
      "photos",
      "photo_files",
      "status",
      "listed_at",
      "expires_at",
      "ended_at",
    ],
    query: (userId) => sql`
      SELECT l.id, l.title, l.description, l.price_pence, l.currency, l.category, l.area_label AS area, l.seller_type,
             l.business_name, l.business_address, l.contact_phone_enc, l.contact_phone_key_id,
             l.contact_phone_hidden AS number_hidden,
             (SELECT count(*)::int FROM public.listing_photos p WHERE p.listing_id = l.id) AS photos,
             ${LISTING_NUMBER} AS listing_number, (${listingPhotoFiles(sql`l.id`)}) AS photo_variants,
             l.status, l.created_at AS listed_at, l.expires_at, l.ended_at
        FROM public.listings l WHERE l.seller_id = ${userId}::uuid ORDER BY l.created_at, l.id`,
    shape: (row: DsarRow, { openPhone }: ShapeContext): DsarRow => {
      const {
        id,
        contact_phone_enc: enc,
        contact_phone_key_id: keyId,
        listing_number: n,
        photo_variants: photos,
        ...rest
      } = row;
      const contact_phone =
        typeof enc === "string" && typeof keyId === "string" && typeof id === "string"
          ? openOrSay(() => openPhone({ kind: "listing", id }, { ciphertext: enc, keyId }))
          : null;
      const paths = listingPhotoFilesOf(Number(n), photos as ListingPhotoRef[] | null).map(
        (f) => f.path,
      );
      return { ...rest, contact_phone, photo_files: paths.length > 0 ? paths.join("; ") : null };
    },
  },
  {
    // P4-01: the customer's seller record (the public seller code and how many listings they have posted).
    category: "marketplace_seller",
    tables: ["marketplace_sellers"],
    columns: ["seller_code", "listings_posted", "started_selling_at"],
    query: (userId) => sql`
      SELECT m.seller_code, m.listings_posted, m.created_at AS started_selling_at
        FROM public.marketplace_sellers m WHERE m.user_id = ${userId}::uuid`,
  },
  {
    // P4-01 (design check LOW): the people the customer blocked, as a listing shows them (display name), and when.
    category: "marketplace_blocks",
    tables: ["user_blocks"],
    columns: ["blocked", "blocked_at"],
    query: (userId) => sql`
      SELECT coalesce(p.full_name, '') AS full_name, b.created_at AS blocked_at
        FROM public.user_blocks b LEFT JOIN public.customer_profiles p ON p.user_id = b.blocked_id
       WHERE b.blocker_id = ${userId}::uuid ORDER BY b.created_at, b.blocked_id`,
    shape: ({ full_name: fullName, ...rest }: DsarRow): DsarRow => ({
      ...rest,
      blocked: sellerDisplayName({
        fullName: typeof fullName === "string" ? fullName : "",
        businessName: null,
      }),
    }),
  },
  {
    // P4-03: the listings whose contact number the customer revealed, and when. C-215: a log outlives its listing's
    // purge, so a listing that is gone shows as such.
    category: "marketplace_reveals",
    tables: ["listing_reveals"],
    columns: ["listing", "revealed_at"],
    query: (userId) => sql`
      SELECT coalesce(l.title, ${LISTING_GONE}) AS listing, r.created_at AS revealed_at
        FROM public.listing_reveals r LEFT JOIN public.listings l ON l.id = r.listing_id
       WHERE r.viewer_id = ${userId}::uuid ORDER BY r.created_at, r.id`,
  },
  {
    // P4-03: when the seller's own listings' number was revealed, and which listing; never who revealed it (other
    // people's data [6]).
    category: "marketplace_reveals_of_my_listings",
    tables: ["listing_reveals"],
    columns: ["listing", "revealed_at"],
    query: (userId) => sql`
      SELECT coalesce(l.title, ${LISTING_GONE}) AS listing, r.created_at AS revealed_at
        FROM public.listing_reveals r LEFT JOIN public.listings l ON l.id = r.listing_id
       WHERE r.seller_id = ${userId}::uuid ORDER BY r.created_at, r.id`,
  },
  {
    // P4-03: an under-18 answer to the 18+ check: only its date is kept (the birth month and year never are).
    category: "age_check",
    tables: ["age_refusals"],
    columns: ["answer", "answered_at"],
    query: (userId) => sql`
      SELECT 'You told us you were under 18' AS answer, a.refused_at AS answered_at
        FROM public.age_refusals a WHERE a.user_id = ${userId}::uuid`,
  },
  {
    // P4-04 (D9): the reports the customer (or, for feedback, the team member) made: what, why, the outcome.
    category: "moderation_reports_made",
    tables: ["moderation_reports"],
    columns: ["about", "reason", "details", "outcome", "reported_at", "decided_at"],
    query: (userId) => sql`
      SELECT i.kind::text AS about, r.reason::text AS reason, r.details, r.status::text AS outcome,
             r.created_at AS reported_at, r.decided_at
        FROM public.moderation_reports r JOIN public.moderation_items i ON i.id = r.item_id
       WHERE r.reporter_id = ${userId}::uuid ORDER BY r.created_at, r.id`,
  },
  {
    // P4-04 (D9): moderation decisions about the customer's listings or seller profile, with their appeals; never
    // the moderator or who reported.
    category: "moderation_actions",
    tables: ["moderation_items", "moderation_actions", "moderation_appeals"],
    columns: ["about", "action", "reason", "acted_at", "appeal", "appeal_status", "appealed_at"],
    query: (userId) => sql`
      SELECT i.kind::text AS about, a.action::text AS action, a.reason, a.created_at AS acted_at,
             ap.text AS appeal, ap.status::text AS appeal_status, ap.created_at AS appealed_at
        FROM public.moderation_actions a JOIN public.moderation_items i ON i.id = a.item_id
        LEFT JOIN public.moderation_appeals ap ON ap.action_id = a.id
       WHERE i.subject_user_id = ${userId}::uuid AND a.action IN ('remove', 'warn', 'suspend')
       ORDER BY a.created_at, a.id`,
  },
  {
    // P4-04 (D2): the customer's marketplace strikes, active or revoked.
    category: "marketplace_strikes",
    tables: ["seller_strikes"],
    columns: ["given_at", "revoked_at"],
    query: (userId) => sql`
      SELECT k.created_at AS given_at, k.revoked_at
        FROM public.seller_strikes k WHERE k.user_id = ${userId}::uuid ORDER BY k.created_at, k.id`,
  },
  {
    // P4-04 (D3): a current marketplace suspension.
    category: "marketplace_suspension",
    tables: ["marketplace_suspensions"],
    columns: ["suspended_at", "automatic"],
    query: (userId) => sql`
      SELECT s.suspended_at, s.automatic
        FROM public.marketplace_suspensions s WHERE s.user_id = ${userId}::uuid`,
  },
  {
    // P4-04 (C-212c): the customer's listings a moderator removed, as they were at the removal.
    category: "removed_listings",
    tables: ["moderation_snapshots"],
    columns: ["title", "description", "reason", "removed_at"],
    query: (userId) => sql`
      SELECT s.title, s.description, s.reason, s.removed_at
        FROM public.moderation_snapshots s WHERE s.seller_id = ${userId}::uuid ORDER BY s.removed_at, s.listing_id`,
  },
];

/**
 * Tables that are not part of a customer's export, with the reason. The coverage test fails on a base table that
 * is in neither list.
 */
export const DSAR_EXCLUDED: Readonly<Record<string, string>> = {
  admin_invites:
    "admin team invitations the Moz Rewards owner sends to an address (P2-15): our staff records, not the customer's account; an accepted one is an admin_members row, and an erasure revokes the open ones and replaces the address on every one (0090)",
  admin_members: "admin accounts are refused a customer export (they are staff of Moz Rewards)",
  admin_tasks: "internal work items about shops (NFC tags), not about a customer",
  admin_view_sessions: "admin support sessions viewing a shop; no customer data",
  application_notes: "admin notes on a business application, not on a customer",
  applications:
    "business applications, matched by email not account; answered by admin from the Applications page",
  audit_export_batches:
    "the audit export's hourly batch index (range, count, hashes, object key); no personal data",
  audit_logs:
    "security record with pseudonymous ids only; withheld under DPA 2018 Sch 2 para 2 (crime prevention); sign-ins are in devices",
  content_settings: "platform copy",
  credit_note_counter: "shop billing counter",
  credit_notes: "shop billing documents",
  customer_exports:
    "a shop owner's export job record (who asked, when); the CSV itself is deleted within 24 h",
  erasure_notices:
    "an erased account's old address, kept only until the deletion confirmation is sent (no account left to export)",
  failed_jobs: "transient job failures (ids only), kept for operations",
  feature_flags: "platform settings",
  integrity_issues: "ledger consistency findings (ids only), internal",
  invoice_counter: "shop billing counter",
  invoice_settings: "the platform's invoice details",
  invoices: "shop billing documents",
  plan_prices: "the platform's plan prices outside the UK, not about a customer",
  featured_slots: "paid homepage placements for shops (P3-05), not about a customer",
  job_cursors: "worker bookkeeping: where a scan stopped (P2-C close M4); no personal data",
  job_heartbeats: "worker health",
  loyalty_programs: "shop programme settings",
  announcements:
    "a shop's announcements (shop content and its recipient count; created_by names the owner, never a customer); what each customer received is in notifications",
  broadcasts:
    "an admin owner's platform notices to shop teams (P4-09; created_by / cancelled_by name admins, never a customer); what each team member received is in notifications",
  broadcast_shops:
    "which shops a platform notice reached (shop ids and a time; P4-09), not about a customer",
  nfc_tag_batches: "admin print batches of shop NFC tags (hardware), not about a customer",
  nfc_tags: "shop NFC tags (hardware)",
  offers:
    "shop offers and Daily Drops (shop content; created_by names shop staff, never a customer)",
  ops_snapshot: "platform health snapshot",
  outbox: "transient job queue (ids only), delivered or cleared",
  push_deliveries:
    "per-device send bookkeeping for a notification (ids, status, attempts; 30 days); every notification itself is in notifications",
  marketing_push_ledger:
    "the cross-shop marketing-push cap's count (ids and a time; 30 days); the notifications themselves are in notifications",
  payments: "shop billing records",
  plan_reminders: "shop plan reminders",
  plans: "shop subscription plans (billing)",
  private_offer_targets:
    "a shop's instruction for whom a private offer goes (a segment or one membership id); every private offer the customer received is in private_offers",
  shop_closures: "shop opening calendar",
  offer_notices:
    "an offer's notification (send time, status, recipient count), not about a customer; what each customer received is in notifications",
  happy_hour_notices:
    "a shop's happy-hour start notice (window, send time, status, recipient count), not about a customer; what each customer received is in notifications",
  shop_notices:
    "the shop's notice-cap ledger (announcement, offer and happy-hour notice ids and times), not about a customer",
  referral_settings: "a shop's referral bonus setting, not about a customer",
  game_platform_settings: "the platform's Stack the Gold limits (one row), not about a customer",
  fraud_award_events:
    "the fraud rules' replay marker per receipt (ids and a time; 90 days), not about a customer; the flags themselves are in fraud_checks",
  fraud_shop_award_days:
    "a shop's daily award count and gold for the fraud rules (P4-08), not about a customer",
  fraud_customer_days:
    "a daily award count per account for the fraud rules (ids, a day, a number; 7 days); withheld under DPA 2018 Sch 2 para 2 (fraud prevention); any flag it raised is in fraud_checks once closed",
  fraud_staff_customer_weeks:
    "a weekly award count per team member and customer for the fraud rules (ids, a week, a number; 6 weeks); withheld under DPA 2018 Sch 2 para 2 (fraud prevention); any flag it raised is in fraud_checks once closed",
  fraud_cursors:
    "worker bookkeeping: where the fraud device sweep stopped (P4-08); no personal data",
  game_reward_settings:
    "a shop's game reward setting (switch, threshold, bonus), not about a customer",
  suggestion_settings:
    "a shop's Suggestions settings (win-back threshold, offer templates), not about a customer",
  shop_gallery: "shop gallery pictures",
  shop_hours: "shop opening hours",
  shop_receipt_counters: "shop receipt numbering",
  shop_suspensions: "admin actions on shops",
  shop_tax_numbers: "a shop's tax number for its invoices (shop billing details)",
  shops: "shop profiles (named in each row as `shop`)",
  spatial_ref_sys: "PostGIS reference data",
  password_resets:
    "emailed password links of shop team members and admins (a token's hash and times, 30 days), not customer data",
  staff_invites: "team invites by email; an accepted one appears in teams",
  two_factors:
    "authenticator secret and backup codes only (secrets); whether it is on is in profile.two_factor_enabled",
  verifications: "short-lived sign-in link tokens (secrets, ≤ 24 h)",
  weekly_owner_emails:
    "a shop owner's weekly summary send records (shop, week, sent time; ids only, 90 days), not about a customer",
};

/** The zip path of a receipt's PDF. */
export function receiptPdfPath(shopSlug: string, number: number): string {
  return `files/receipts/${shopSlug}-${String(number)}.pdf`;
}

/** The zip path of a receipt photo (the display variant). */
export function receiptPhotoPath(shopSlug: string, number: number, format: string): string {
  return `files/receipt-photos/${shopSlug}-${String(number)}.${format}`;
}

/** One stored file the zip carries: its private-bucket key and its path in the zip. */
export type DsarFile = { key: string; path: string };

/** The user's stored files (receipt PDFs, receipt photos, listing photos), with their zip paths. */
export async function readDsarFiles(scope: SystemScope, userId: string): Promise<DsarFile[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      slug: string;
      number: number;
      pdf_key: string | null;
      variants: UploadVariant[] | null;
    }>(sql`
      SELECT sh.slug, r.number, r.pdf_key, u.variants
        FROM public.receipts r JOIN public.shops sh ON sh.id = r.shop_id
        LEFT JOIN public.uploads u ON u.id = r.photo_upload_id AND u.status = 'ready'
       WHERE r.membership_id IN (${myMemberships(userId)})
       ORDER BY r.created_at, r.id`),
  );
  const files: DsarFile[] = [];
  for (const r of rows) {
    if (r.pdf_key) files.push({ key: r.pdf_key, path: receiptPdfPath(r.slug, r.number) });
    const v = displayVariant(r.variants ?? []);
    if (v) files.push({ key: v.key, path: receiptPhotoPath(r.slug, r.number, v.format) });
  }
  const listingRows = await withScope(scope, (q) =>
    q.execute<{ n: number; photos: ListingPhotoRef[] | null }>(sql`
      SELECT ${LISTING_NUMBER}::int AS n, (${listingPhotoFiles(sql`l.id`)}) AS photos
        FROM public.listings l WHERE l.seller_id = ${userId}::uuid ORDER BY l.created_at, l.id`),
  );
  for (const r of listingRows) files.push(...listingPhotoFilesOf(r.n, r.photos));
  return files;
}

/** Every source's rows for one user: `{ category: rows }`, each row with exactly the source's columns. */
export async function readDsarData(
  scope: SystemScope,
  userId: string,
  openPhone: OpenPhone,
): Promise<Record<string, DsarRow[]>> {
  const out: Record<string, DsarRow[]> = {};
  for (const source of DSAR_SOURCES) {
    const rows = await withScope(scope, (q) => q.execute<DsarRow>(source.query(userId)));
    out[source.category] = [...rows].map((raw) => {
      const shaped = source.shape ? source.shape({ ...raw }, { userId, openPhone }) : raw;
      const row: DsarRow = {};
      for (const c of source.columns) row[c] = shaped[c] ?? null;
      return row;
    });
  }
  return out;
}
