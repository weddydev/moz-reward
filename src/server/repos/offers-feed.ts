import "server-only";
import { and, eq, inArray, isNull, notInArray, type SQL, sql } from "drizzle-orm";
import { type CountryCode, COUNTRY_CODES } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import {
  type HappyHours,
  happyHoursFromStored,
  type StoredHappyHours,
} from "@/lib/loyalty/happy-hour";
import {
  FEATURED_MAX,
  FEED_CATEGORIES,
  type FeedCategory,
  type FeedCursor,
  namedCategoryKeys,
  NEAR_RADIUS_M,
} from "@/lib/offers/feed";
import type { OfferKind } from "@/lib/offers/rules";
import { type PlanAction, planAllows } from "@/lib/plan-state";
import { londonMonthStart } from "@/lib/time";
import type { UploadVariant } from "@/lib/uploads";
import type { CustomerScope, PublicScope } from "@/server/authz/scope";
import {
  customerProfiles,
  featuredSlots,
  memberships,
  offers,
  savedOffers,
  shopStatus,
  shops,
} from "@/server/db/schema";
import { type Executor, ownedBy, withScope } from "./_base";
import { isReviewer, shopOnViewersSide } from "./review-wall";

/**
 * What visitors and customers read of offers (P3-05, plan §1). One rule for every surface, written out here and
 * repeated by RLS (0067): live and running at `now`, the shop's status lists offers (C-138), 18+ only for an
 * adult-confirmed customer, and the audience includes the viewer (everyone, members, or their segment right now).
 * A location is a query parameter only: never stored, logged or cached.
 */
export type FeedScope = PublicScope | CustomerScope;

export type FeedFilter = {
  now: Date;
  limit: number;
  /** Already escaped, with its wildcards (`%…%`). */
  pattern?: string | null;
  category?: FeedCategory | null;
  near?: LngLat | null;
  /** IC-2: only shops in these countries. Reads of one shop, one offer or saved offers name none. */
  countries?: readonly CountryCode[];
  kind?: OfferKind;
  shopId?: string;
  offerId?: string;
  excludeOfferId?: string;
  /** Only the customer's bookmarks. */
  saved?: boolean;
  after?: FeedCursor | null;
};

export type FeedRow = {
  id: string;
  kind: OfferKind;
  title: string;
  description: string;
  terms: string | null;
  startsAt: Date;
  endsAt: Date;
  shopId: string;
  shopCode: string;
  shopName: string;
  shopLogoUrl: string | null;
  town: string | null;
  country: string;
  distanceM: number | null;
  claimsPerCustomer: number;
  stockLimit: number | null;
  soldOut: boolean;
  variants: UploadVariant[];
  cursor: FeedCursor;
};

/** The shop statuses in which `action` is allowed (PRODUCT §15's matrix). */
export const statusesFor = (action: PlanAction): (typeof shopStatus.enumValues)[number][] =>
  shopStatus.enumValues.filter((s) => planAllows(action, s));

/** The audience part of the rule. A visitor: offers for everyone, never 18+. */
async function viewerRule(q: Executor, scope: FeedScope, now: Date): Promise<SQL | undefined> {
  if (scope.kind !== "customer") {
    return and(eq(offers.audience, "all"), eq(offers.ageRestricted, false));
  }
  const [profile] = await q
    .select({ adult: customerProfiles.isAdultConfirmed })
    .from(customerProfiles)
    .where(ownedBy(customerProfiles.userId, scope));
  const segmentIds = [
    ...(await q.execute<{ offer_id: string }>(
      sql`SELECT offer_id FROM public.customer_segment_offers(
            ${now.toISOString()}::timestamptz, ${londonMonthStart(now).toISOString()}::timestamptz)`,
    )),
  ].map((r) => r.offer_id);
  const memberOf = q
    .select({ id: memberships.shopId })
    .from(memberships)
    .where(ownedBy(memberships.userId, scope, isNull(memberships.leftAt)));
  return and(
    profile?.adult ? undefined : eq(offers.ageRestricted, false),
    sql`(${offers.audience} = 'all'
         OR (${offers.audience} = 'members' AND ${inArray(offers.shopId, memberOf)})
         ${segmentIds.length > 0 ? sql`OR ${inArray(offers.id, segmentIds)}` : sql``})`,
  );
}

function categoryRule(category: FeedCategory): SQL {
  return category === "other"
    ? notInArray(shops.category, namedCategoryKeys())
    : inArray(shops.category, [...FEED_CATEGORIES[category].keys]);
}

async function select(q: Executor, scope: FeedScope, f: FeedFilter): Promise<FeedRow[]> {
  const at = f.now.toISOString();
  const near = f.near
    ? sql`public.offer_feed_near(${f.near.lng}::float8, ${f.near.lat}::float8, ${NEAR_RADIUS_M}::int)`
    : null;
  const distance = near ? sql<number>`near.distance_m` : sql<null>`NULL::int`;
  const startUs = sql<string>`(extract(epoch FROM ${offers.startsAt}) * 1000000)::bigint`;
  const after = f.after;
  const where = and(
    eq(offers.status, "live"),
    shopOnViewersSide(offers.shopId, scope),
    sql`${offers.startsAt} <= ${at}::timestamptz`,
    sql`${offers.endsAt} > ${at}::timestamptz`,
    inArray(shops.status, statusesFor("offer-listing")),
    await viewerRule(q, scope, f.now),
    f.pattern
      ? sql`${offers.id} IN (SELECT offer_id FROM public.offer_feed_search(${f.pattern}))`
      : undefined,
    f.category ? categoryRule(f.category) : undefined,
    // The reviewer may sit in any country; the one shop they see is in the UK.
    f.countries && !isReviewer(scope) ? inArray(shops.country, [...f.countries]) : undefined,
    f.kind ? eq(offers.kind, f.kind) : undefined,
    f.shopId ? eq(offers.shopId, f.shopId) : undefined,
    f.offerId ? eq(offers.id, f.offerId) : undefined,
    f.excludeOfferId ? sql`${offers.id} <> ${f.excludeOfferId}::uuid` : undefined,
    f.saved && scope.kind === "customer"
      ? inArray(
          offers.id,
          q
            .select({ id: savedOffers.offerId })
            .from(savedOffers)
            .where(ownedBy(savedOffers.userId, scope)),
        )
      : undefined,
    !after
      ? undefined
      : near
        ? sql`(near.distance_m, ${offers.id}) > (${after.n}::int, ${after.id}::uuid)`
        : sql`(${offers.startsAt}, ${offers.id})
              < ('epoch'::timestamptz + ${after.n}::bigint * interval '1 microsecond', ${after.id}::uuid)`,
  );
  const base = q
    .select({
      id: offers.id,
      kind: offers.kind,
      title: offers.title,
      description: offers.description,
      terms: offers.terms,
      startsAt: sql<Date>`${offers.startsAt}`.mapWith(offers.startsAt),
      endsAt: sql<Date>`${offers.endsAt}`.mapWith(offers.endsAt),
      shopId: offers.shopId,
      shopCode: shops.shopCode,
      shopName: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
      shopLogoUrl: shops.logoUrl,
      town: shops.town,
      country: shops.country,
      distanceM: distance,
      claimsPerCustomer: offers.claimsPerCustomer,
      stockLimit: offers.stockLimit,
      soldOut: sql<boolean>`coalesce(${offers.claimedCount} >= ${offers.stockLimit}, false)`,
      sort: near ? sql<string>`near.distance_m::text` : sql<string>`${startUs}::text`,
    })
    .from(offers)
    .innerJoin(shops, eq(shops.id, offers.shopId))
    .$dynamic();
  const rows = near
    ? await base
        .innerJoin(sql`${near} AS near`, sql`near.shop_id = ${offers.shopId}`)
        .where(where)
        .orderBy(sql`near.distance_m, ${offers.id}`)
        .limit(f.limit)
    : await base
        .where(where)
        .orderBy(sql`${offers.startsAt} DESC NULLS LAST, ${offers.id} DESC NULLS LAST`)
        .limit(f.limit);
  if (rows.length === 0) return [];
  const banners = await q.execute<{ offer_id: string; variants: UploadVariant[] | null }>(
    sql`SELECT * FROM public.offer_banner_variants(${sql.param(rows.map((r) => r.id))}::uuid[])`,
  );
  const variants = new Map([...banners].map((b) => [b.offer_id, b.variants ?? []]));
  return rows.map(({ sort, ...r }) => ({
    ...r,
    variants: variants.get(r.id) ?? [],
    cursor: { n: sort, id: r.id },
  }));
}

/** The offers this viewer may see, newest start first (near me: nearest first). */
export const readFeed = (scope: FeedScope, filter: FeedFilter): Promise<FeedRow[]> =>
  withScope(scope, (q) => select(q, scope, filter));

export type FeaturedRow = FeedRow & { slot: { startsAt: Date; endsAt: Date } };

/**
 * Running slots through the definer (0091, P3-13), each shop once, in a state that may be featured (C-138). Its limit
 * covers three places in every country, on or off (IC-2, M1); the country filter comes after it, so bookings kept in a
 * country that is off never push out another country's place.
 */
const runningSlots = (
  q: Executor,
  at: string,
  only: { shopId?: string; countries?: readonly CountryCode[] },
) =>
  // The web reads no slot row itself, so a slot's payment columns stay admin owner/finance's.
  q
    .select({
      shopId: sql<string>`slot.shop_id`,
      startsAt: sql`slot.starts_at`.mapWith(featuredSlots.startsAt),
      endsAt: sql`slot.ends_at`.mapWith(featuredSlots.endsAt),
    })
    .from(
      sql`public.offer_feed_featured(${at}::timestamptz, ${FEATURED_MAX * COUNTRY_CODES.length}::int) AS slot`,
    )
    .innerJoin(shops, sql`${shops.id} = slot.shop_id`)
    .where(
      and(
        inArray(shops.status, statusesFor("featured")),
        only.shopId ? sql`slot.shop_id = ${only.shopId}` : undefined,
        only.countries ? inArray(shops.country, [...only.countries]) : undefined,
      ),
    )
    .orderBy(sql`slot.starts_at`, sql`slot.slot_id`);

const windowOf = (s: { startsAt: Date; endsAt: Date }) => ({
  startsAt: s.startsAt,
  endsAt: s.endsAt,
});

/**
 * The Featured block of these countries (the page asks for one): the newest visible offer of each shop in a running
 * slot, at most 3, oldest slot first, each with its slot's window (the page re-checks it at render).
 */
export async function readFeatured(
  scope: FeedScope,
  countries: readonly CountryCode[],
  now: Date,
): Promise<FeaturedRow[]> {
  const at = now.toISOString();
  return withScope(scope, async (q) => {
    const slots = await runningSlots(q, at, { countries });
    const out: FeaturedRow[] = [];
    const seen = new Set<string>();
    for (const s of slots) {
      if (out.length === FEATURED_MAX) break;
      if (seen.has(s.shopId)) continue;
      seen.add(s.shopId);
      const [row] = await select(q, scope, { now, shopId: s.shopId, limit: 1 });
      if (row) out.push({ ...row, slot: windowOf(s) });
    }
    return out;
  });
}

/** The shop's running slot (the offer page's Featured label), or null. */
export async function readFeaturedSlot(
  scope: FeedScope,
  shopId: string,
  now: Date,
): Promise<{ startsAt: Date; endsAt: Date } | null> {
  const [slot] = await withScope(scope, (q) => runningSlots(q, now.toISOString(), { shopId }));
  return slot ? windowOf(slot) : null;
}

/** At most this many shops per `shop_happy_hours()` call (the definer refuses more). */
const HAPPY_HOURS_BATCH = 100;

/**
 * P3-09: the happy hours in force at `now` of these shops (feed badges), through the definer (0106): visitors and
 * customers read no programme row themselves. Shops without a programme or in a state that shows no offers are
 * left out.
 */
export async function readShopHappyHours(
  scope: FeedScope,
  shopIds: readonly string[],
  now: Date,
): Promise<Map<string, HappyHours>> {
  const out = new Map<string, HappyHours>();
  const ids = [...new Set(shopIds)];
  for (let i = 0; i < ids.length; i += HAPPY_HOURS_BATCH) {
    const batch = ids.slice(i, i + HAPPY_HOURS_BATCH);
    const rows = await withScope(scope, (q) =>
      q.execute<{ shop_id: string; happy_hours: StoredHappyHours }>(
        sql`SELECT shop_id, happy_hours FROM public.shop_happy_hours(${`{${batch.join(",")}}`}::uuid[], ${now.toISOString()}::timestamptz)`,
      ),
    );
    for (const r of rows) out.set(r.shop_id, happyHoursFromStored(r.happy_hours));
  }
  return out;
}

/** Which of these offers the customer bookmarked. */
export async function readSavedIds(scope: CustomerScope, offerIds: string[]): Promise<string[]> {
  if (offerIds.length === 0) return [];
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: savedOffers.offerId })
      .from(savedOffers)
      .where(ownedBy(savedOffers.userId, scope, inArray(savedOffers.offerId, offerIds))),
  );
  return rows.map((r) => r.id);
}

/** Bookmark on or off (idempotent). Saving an offer the customer can't read is refused by RLS (42501). */
export async function setSaved(
  scope: CustomerScope,
  offerId: string,
  saved: boolean,
): Promise<void> {
  await withScope(scope, async (q) => {
    if (saved) {
      await q.insert(savedOffers).values({ userId: scope.userId, offerId }).onConflictDoNothing();
    } else {
      await q
        .delete(savedOffers)
        .where(ownedBy(savedOffers.userId, scope, eq(savedOffers.offerId, offerId)));
    }
  });
}
