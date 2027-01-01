import "server-only";
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { ShopCode, ShopId } from "@/lib/brand";
import {
  CodeCollisionError,
  generateShopCode,
  normaliseShopCode,
  withUniqueCode,
} from "@/lib/codes";
import type { LngLat } from "@/lib/geo";
import { type RewardPreview, rewardPreview } from "@/lib/loyalty/preview";
import type { MilestoneRule } from "@/lib/loyalty/programme";
import { effectiveShopStatus } from "@/lib/plan-state";
import { readSocialLinks, type SocialLinks } from "@/lib/social-links";
import { addDays, shopDate } from "@/lib/time";
import {
  type AdminScope,
  type CustomerScope,
  type PublicScope,
  publicScope,
  type ShopReadScope,
} from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { plans, shopClosures, shopHours, shops } from "@/server/db/schema";
import { opsAlert } from "@/server/security/alert";
import { inShop, withScope } from "./_base";

const PUBLIC_SHOP_READ = publicScope(
  "public shop identity (name of an active shop, as printed on its QR code and landing page)",
);

/**
 * Name of a live shop by its public code (active, expiring, grace or restricted: a lapsing plan is still the
 * shop, P2-10), or null (unknown, pending, suspended and closed shops look the same).
 * The code is normalised first (case, spaces, a dash); anything that can't be a code returns null without a query.
 */
export async function findActiveShopName(input: string): Promise<string | null> {
  const shopCode = normaliseShopCode(input);
  if (!shopCode) return null;
  const [row] = await withScope(PUBLIC_SHOP_READ, (q) =>
    q
      .select({ name: shops.name, tradingName: shops.tradingName })
      .from(shops)
      .where(and(eq(shops.shopCode, shopCode), inArray(shops.status, [...LANDING_LIVE_STATUSES])))
      .limit(1),
  );
  return row ? (row.tradingName ?? row.name) : null;
}

export type NewShop = Omit<
  typeof shops.$inferInsert,
  "id" | "shopCode" | "createdAt" | "updatedAt"
> & {
  /** P2-09: the activation names the shop before inserting it (applications.shop_id, deferred FK). */
  id?: ShopId;
};

/**
 * Creates a shop with a fresh 6-character code (P1-01, PRODUCT §3). The unique index decides: a clash retries
 * with a new code inside a savepoint (the caller's transaction survives it), at most 5 times; after that the
 * error is raised to the caller and alerted (`codes.exhausted`), never a duplicate or a shorter code.
 * admin-scope: an audited admin write of one new shop (admin owner/support by RLS), never a read.
 */
export async function createShop(
  scope: AdminScope,
  input: NewShop,
  opts: {
    tx?: Transaction;
    /** Tests only: force collisions. */
    generate?: () => ShopCode;
    /** P2-09: the slug from the drawn code (unique with it), replacing `input.slug`. */
    slugFor?: (shopCode: ShopCode) => string;
  } = {},
): Promise<{ id: ShopId; shopCode: ShopCode }> {
  return withScope(
    scope,
    async (q) => {
      try {
        return await withUniqueCode(
          (shopCode) =>
            q.transaction(async (sp) => {
              const [row] = await sp
                .insert(shops)
                .values({
                  ...input,
                  ...(opts.slugFor ? { slug: opts.slugFor(shopCode) } : {}),
                  shopCode,
                })
                .returning({ id: shops.id, shopCode: shops.shopCode });
              if (!row) throw new Error("createShop: no row returned");
              return row;
            }),
          opts.generate ?? generateShopCode,
        );
      } catch (err) {
        if (err instanceof CodeCollisionError) {
          opsAlert("codes.exhausted", { kind: "shop_code", attempts: err.attempts });
        }
        throw err;
      }
    },
    opts.tx,
  );
}

export type ShopSummary = {
  id: string;
  name: string;
  town: string | null;
  /** The shop's plan state (PRODUCT §14: pending → active → expiring → grace → restricted …). */
  status: (typeof shops.$inferSelect)["status"];
};

/**
 * The shop a shop scope acts on, for the portal shell's shop switcher (P0-12): display name, town and plan state.
 * Read under that membership's own scope, so a user only ever sees names of shops they belong to. The status is
 * the **effective** one (the plan's dates at `now`, as the dashboard banner and every plan check read it), not
 * the stored column, which lags until the 07:00 job (P2-B close QA minor 1). A plan row the scope can't read
 * (an admin's view-as: support has no `plans` policy) leaves the stored status.
 */
export async function shopSummary(
  scope: ShopReadScope,
  now: Date = new Date(),
): Promise<ShopSummary | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        id: shops.id,
        name: shops.name,
        tradingName: shops.tradingName,
        town: shops.town,
        status: shops.status,
        planType: plans.type,
        expiresOn: plans.expiresOn,
      })
      .from(shops)
      .leftJoin(plans, eq(plans.shopId, shops.id))
      .where(inShop(shops.id, scope))
      .limit(1),
  );
  if (!row) return null;
  const plan = row.planType === null ? null : { type: row.planType, expiresOn: row.expiresOn };
  return {
    id: row.id,
    name: row.tradingName ?? row.name,
    town: row.town,
    status: effectiveShopStatus(row.status, plan, now),
  };
}

/** Shop statuses whose landing page works normally (PRODUCT §14: a restricted plan still shows its landing). */
export const LANDING_LIVE_STATUSES = ["active", "expiring", "grace", "restricted"] as const;
type LandingLiveStatus = (typeof LANDING_LIVE_STATUSES)[number];
export const isLandingLive = (status: string): status is LandingLiveStatus =>
  (LANDING_LIVE_STATUSES as readonly string[]).includes(status);

/** The public profile behind `/s/[code]` (P1-02). Public data only: nothing about any user. */
export type ShopLandingData =
  | { kind: "none" }
  | { kind: "gone"; status: "suspended" | "closed"; name: string }
  | {
      kind: "live";
      shop: {
        id: string;
        shopCode: string;
        name: string;
        category: string;
        description: string | null;
        addressLine1: string | null;
        addressLine2: string | null;
        town: string | null;
        postcode: string | null;
        /** DI-01: the shop's country code; outside the UK its name ends the address. */
        country: string;
        location: LngLat | null;
        googlePlaceId: string | null;
        phone: string | null;
        logoUrl: string | null;
        coverUrl: string | null;
        /** fix-qa-1212 Visitor 3: only links that pass `readSocialLinks` (the network's own https host). */
        socialLinks: SocialLinks;
        status: LandingLiveStatus;
      };
      hours: { weekday: number; opens: string; closes: string }[];
      /** Closures from yesterday (London date) for 9 days: enough for today, overnight and this week. */
      closures: { date: string; note: string | null }[];
      /** P1-08 (C-50): what a member joining now works towards; null until the shop sets up its programme. */
      reward: RewardPreview | null;
    };

type PreviewRow = {
  version: number;
  ingot_size: number;
  main_reward: string;
  milestones: MilestoneRule[];
  active_from: string | Date;
  rewards_from: string | Date;
};

const PUBLIC_LANDING_READ = publicScope(
  "public shop landing page (profile, hours and closures of a shop, as printed on its QR code)",
);

/**
 * Reads a shop's public landing data by an already-normalised code (`normaliseShopCode`). Pending and unknown
 * shops are `none` (RLS hides pending shops from the public too); suspended and closed shops return only
 * their name. Callers go through `loadShopLanding` (src/server/services/shop-landing.ts), which caches this.
 */
export async function readShopLanding(
  shopCode: ShopCode,
  /** Today in London (YYYY-MM-DD, `londonDate`): the closures window is built around it, never the DB clock. */
  today: string,
  /** The moment the reward preview resolves the programme version at (cached with the rest for 60 s). */
  now: Date = new Date(),
  /** W7: the review account's own scope, whose answer is never cached; everybody else reads as the public. */
  scope: PublicScope | CustomerScope = PUBLIC_LANDING_READ,
): Promise<ShopLandingData> {
  return withScope(scope, async (q) => {
    const [row] = await q
      .select({
        id: shops.id,
        shopCode: shops.shopCode,
        name: shops.name,
        tradingName: shops.tradingName,
        category: shops.category,
        description: shops.description,
        addressLine1: shops.addressLine1,
        addressLine2: shops.addressLine2,
        town: shops.town,
        postcode: shops.postcode,
        country: shops.country,
        location: shops.location,
        googlePlaceId: shops.googlePlaceId,
        phone: shops.phone,
        logoUrl: shops.logoUrl,
        coverUrl: shops.coverUrl,
        socialLinks: shops.socialLinks,
        status: shops.status,
      })
      .from(shops)
      .where(eq(shops.shopCode, shopCode))
      .limit(1);
    if (!row || row.status === "pending") return { kind: "none" };
    const name = row.tradingName ?? row.name;
    if (row.status === "suspended" || row.status === "closed") {
      return { kind: "gone", status: row.status, name };
    }
    const { tradingName: _t, socialLinks, ...shop } = row;
    // DI-03: a shop outside the UK frames its closures around its own date.
    const day = row.country === "GB" ? today : shopDate(now, row.country);
    const [hours, closures, versions] = await Promise.all([
      q
        .select({ weekday: shopHours.weekday, opens: shopHours.opens, closes: shopHours.closes })
        .from(shopHours)
        .where(eq(shopHours.shopId, row.id))
        .orderBy(asc(shopHours.weekday), asc(shopHours.opens)),
      q
        .select({ date: shopClosures.date, note: shopClosures.note })
        .from(shopClosures)
        .where(
          and(
            eq(shopClosures.shopId, row.id),
            gte(shopClosures.date, addDays(day, -1)),
            lt(shopClosures.date, addDays(day, 8)),
          ),
        )
        .orderBy(asc(shopClosures.date)),
      // Public part only, mystery texts blanked, live shops only (0026; loyalty_programs itself stays closed).
      q.execute<PreviewRow>(sql`SELECT * FROM public.shop_reward_preview(${row.id})`),
    ]);
    return {
      kind: "live",
      shop: { ...shop, name, status: row.status, socialLinks: readSocialLinks(socialLinks) },
      hours: hours.map((h) => ({ ...h, opens: h.opens.slice(0, 5), closes: h.closes.slice(0, 5) })),
      closures,
      reward: rewardPreview(
        [...versions].map((v) => ({
          version: v.version,
          ingotSize: v.ingot_size,
          mainReward: { text: v.main_reward },
          milestones: v.milestones,
          activeFrom: new Date(v.active_from),
          rewardsFrom: new Date(v.rewards_from),
        })),
        now,
      ),
    };
  });
}

const JOINABLE = new Set(["active", "expiring", "grace", "restricted"]);

/**
 * The shop a customer is joining, by code (P1-04). A plain read under the customer's own scope: `FOR SHARE`
 * would need an UPDATE policy the customer doesn't have (RLS), and the membership's FK already takes a key-share
 * lock on the shop row. The memberships guard (0020) re-checks the status at insert, as the database wall.
 */
export async function findJoinableShop(
  scope: CustomerScope,
  shopCode: string,
  tx: Transaction,
): Promise<
  { kind: "live"; id: string; name: string; country: string } | { kind: "gone" } | { kind: "none" }
> {
  const code = normaliseShopCode(shopCode);
  if (!code) return { kind: "none" };
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: shops.id,
          name: shops.name,
          tradingName: shops.tradingName,
          status: shops.status,
          country: shops.country,
        })
        .from(shops)
        .where(eq(shops.shopCode, code))
        .limit(1),
    tx,
  );
  if (!row || row.status === "pending") return { kind: "none" };
  if (!JOINABLE.has(row.status)) return { kind: "gone" };
  return {
    kind: "live",
    id: row.id,
    name: row.tradingName ?? row.name,
    country: row.country,
  };
}

/**
 * The code of a shop that is taking members, by id (P1-09: `/shops/[id]` for a signed-in non-member shows the
 * shop's public page with the join CTA). Null for pending (RLS hides them), suspended, closed and unknown
 * shops, which all get the not-found page. Only the public code: the page reads the rest from the cached
 * landing data, as `/s/[code]` does.
 */
export async function findJoinableShopCode(
  scope: CustomerScope,
  shopId: ShopId,
): Promise<string | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ shopCode: shops.shopCode, status: shops.status })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1),
  );
  return row && JOINABLE.has(row.status) ? row.shopCode : null;
}

/**
 * P2-06: what the QR & NFC kit prints, for the scoped shop's active team only. Active shops are publicly
 * readable, so membership is checked here too (`app_in_shop()`): a job left behind by a removed team member reads
 * nothing. An admin's view as shop (P2-12) is held to its open view's shop (`app_viewas_shop_id()`) instead.
 */
export type KitShop = {
  id: string;
  shopCode: string;
  name: string;
  tradingName: string | null;
  logoUrl: string | null;
};

export async function readKitShop(scope: ShopReadScope, tx?: Transaction): Promise<KitShop | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: shops.id,
          shopCode: shops.shopCode,
          name: shops.name,
          tradingName: shops.tradingName,
          logoUrl: shops.logoUrl,
        })
        .from(shops)
        .where(
          and(
            inShop(shops.id, scope),
            // An admin's view as shop has no membership: it is held to the shop its open view names instead.
            scope.kind === "viewas"
              ? sql`${shops.id} = (SELECT app_viewas_shop_id())`
              : sql`(SELECT app_in_shop())`,
          ),
        )
        .limit(1),
    tx,
  );
  return row ?? null;
}
