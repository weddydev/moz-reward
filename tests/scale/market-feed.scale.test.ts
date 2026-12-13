import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { LngLat } from "@/lib/geo";
import { NEAR_RADIUS_M } from "@/lib/marketplace/feed";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  type MarketQuery,
  type MarketViewer,
  loadMarketFeed,
  loadNearListings,
} from "@/server/services/listing-reads";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";

/**
 * C-216 (P4-01 criteria walk → P4-10 step E): the Market's keyset paging at 10,000 live listings. Walking every page
 * of the feed, a search and near me, by cursor, returns each live listing exactly once (no duplicate, no gap) in the
 * order the cursor promises, even where many listings share a creation instant (the feed's tie-break is the id) or a
 * distance (every listing in a district shares its centre, so near me's ties run to a thousand); listings that are
 * not live (sold, ended, expired, an admin-blocked seller, a seller the viewer blocked) never appear. Each page read
 * is timed: p95 under the P3-05 feed server-time budget (DECISIONS 13 Dec "P4-10 step E"). The signed-in reads are
 * the uncached path (a visitor's feed pages are cached, near me never is). Opt-in:
 * `pnpm test:scale tests/scale/market-feed.scale.test.ts`.
 */
const SELLERS = 3_334;
/** Each seller has at most 3 live listings (the listing rules); 3 each, so the live set is ~10,000. */
const PER_SELLER = 3;
/** Listings share creation instants in groups of this size (the feed's id tie-break). */
const SAME_INSTANT = 5;
const LIMIT_MS = 200;

/** District centres (as postcodes.io gives them): seven inside near me's radius of Camden, LE1 outside it. */
const DISTRICTS = [
  ["NW1", 51.5352, -0.1427],
  ["E14", 51.505, -0.0201],
  ["SE1", 51.4991, -0.0965],
  ["N1", 51.5388, -0.0997],
  ["W2", 51.5143, -0.1825],
  ["SW9", 51.4677, -0.1131],
  ["E8", 51.5434, -0.0638],
  ["LE1", 52.6331, -1.1307],
] as const;
const CAMDEN: LngLat = { lat: 51.5352, lng: -0.1427 };
const WORDS = [
  "bike",
  "sofa",
  "lamp",
  "drill",
  "pram",
  "guitar",
  "kettle",
  "desk",
  "jacket",
  "tent",
];
const CATEGORIES = [
  "electronics",
  "mobiles",
  "home",
  "fashion",
  "kids",
  "sports",
  "books",
  "other",
];

/** A text[] literal (drizzle would spread a JS array into a parameter list). */
const textArray = (xs: readonly string[]) =>
  sql.raw(`ARRAY[${xs.map((x) => `'${x}'`).join(", ")}]::text[]`);

const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const memberCode = (n: string) =>
  sql.raw(`(SELECT string_agg(substr('${CODE_ALPHABET}', 1 + ((${n}) / (30::bigint ^ k)::bigint % 30)::int, 1), '' ORDER BY k)
     FROM generate_series(0, 5) k)`);

const p95 = (ms: number[]): number => {
  const sorted = [...ms].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? Number.NaN;
};

type Walk = { ids: string[]; pages: number; ms: number[] };

/** Every page from the first, following `next` until it is null (a hard stop well past the expected count). */
async function walk(
  read: (cursor: string | null) => Promise<{ cards: { id: string }[]; next: string | null }>,
  maxPages: number,
): Promise<Walk> {
  const ids: string[] = [];
  const ms: number[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const t0 = performance.now();
    const out = await read(cursor);
    ms.push(performance.now() - t0);
    ids.push(...out.cards.map((c) => c.id));
    if (!out.next) return { ids, pages: page + 1, ms };
    cursor = out.next;
  }
  throw new Error(`still paging after ${String(maxPages)} pages`);
}

const ids = (rows: Iterable<Record<string, unknown>>): string[] =>
  [...rows].map((r) => String(r.id));

describe("[P4-10] C-216: Market keyset paging at 10,000 live listings", () => {
  it(
    `[P4-10] feed, search and near me page through every live listing once, in order; page read p95 < ${String(LIMIT_MS)} ms`,
    { timeout: 20 * 60_000 },
    async () => {
      const viewer = await makeUser();
      await makeCustomerProfile(viewer.id);
      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`
          CREATE TEMP TABLE scale_sellers ON COMMIT DROP AS
          SELECT gen_random_uuid() AS uid, g FROM generate_series(1, ${SELLERS}) g`);
        await tx.execute(sql`
          INSERT INTO users (id, name, email, email_verified, blocked_at)
          SELECT uid, 'Scale seller', 'scale-mk-' || uid || '@test.moz.invalid', true,
                 -- One seller in 100 is admin-blocked: their listings stay active but are never shown.
                 CASE WHEN g % 100 = 0 THEN now() END
            FROM scale_sellers`);
        await tx.execute(sql`
          INSERT INTO customer_profiles (user_id, full_name, member_id, is_adult_confirmed, adult_confirmed_at)
          SELECT uid, 'Seller ' || g || ' Scale', ${memberCode("700000000 + g")}, true, now() FROM scale_sellers`);
        await tx.execute(sql`
          INSERT INTO marketplace_sellers (user_id, seller_code)
          SELECT uid, substr(md5(uid::text), 1, 12) FROM scale_sellers`);
        // The viewer blocked 7 sellers (their listings drop out of the viewer's pages, both ways).
        await tx.execute(sql`
          INSERT INTO user_blocks (blocker_id, blocked_id)
          SELECT ${viewer.id}::uuid, uid FROM scale_sellers WHERE g % 450 = 7`);
        // Listing k (1..3) of seller g. Instants: groups of SAME_INSTANT share one (ties for the id tie-break).
        // Noise that must never show: every 40th is sold, every 41st ended, every 43rd expired an hour ago.
        await tx.execute(sql`
          INSERT INTO listings (id, seller_id, status, title, description, price_pence, category, area_label,
                                area_district, area_point, seller_type, created_at, expires_at, ended_at)
          SELECT gen_random_uuid(), s.uid,
                 (CASE WHEN n % 40 = 0 THEN 'sold' WHEN n % 41 = 0 THEN 'ended' ELSE 'active' END)::listing_status,
                 initcap((${textArray(WORDS)})[1 + n % ${WORDS.length}]) || ' no. ' || n,
                 'Collection only. Scale listing ' || n || '.',
                 (n * 37) % 100000,
                 (${textArray(CATEGORIES)})[1 + n % ${CATEGORIES.length}],
                 'Area ' || d.code, d.code,
                 ST_SetSRID(ST_MakePoint(d.lng, d.lat), 4326)::geography,
                 'private',
                 now() - ((n / ${SAME_INSTANT}) * interval '7 seconds'),
                 CASE WHEN n % 43 = 0 THEN now() - interval '1 hour'
                      ELSE now() - ((n / ${SAME_INSTANT}) * interval '7 seconds') + interval '30 days' END,
                 CASE WHEN n % 40 = 0 OR n % 41 = 0 THEN now() END
            FROM scale_sellers s
           CROSS JOIN generate_series(1, ${PER_SELLER}) k
           CROSS JOIN LATERAL (SELECT (s.g - 1) * ${PER_SELLER} + k AS n) nn
           CROSS JOIN LATERAL (SELECT code, lat, lng
                                 FROM (VALUES ${sql.raw(
                                   DISTRICTS.map(
                                     ([code, lat, lng], i) =>
                                       `(${String(i)}, '${code}', ${String(lat)}::float8, ${String(lng)}::float8)`,
                                   ).join(", "),
                                 )}) v(i, code, lat, lng)
                                WHERE v.i = nn.n % ${DISTRICTS.length}) d`);
      });
      for (const t of [
        "users",
        "customer_profiles",
        "marketplace_sellers",
        "user_blocks",
        "listings",
      ])
        await db().execute(sql.raw(`ANALYZE ${t}`));

      // What the viewer may see, by the live rule written out (the same rule the reads and RLS apply).
      const visible = sql`l.status = 'active' AND l.expires_at > now()
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.seller_id AND u.blocked_at IS NULL AND u.erased_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM marketplace_suspensions ms WHERE ms.user_id = l.seller_id)
        AND NOT EXISTS (SELECT 1 FROM user_blocks b
                         WHERE (b.blocker_id = ${viewer.id}::uuid AND b.blocked_id = l.seller_id)
                            OR (b.blocked_id = ${viewer.id}::uuid AND b.blocker_id = l.seller_id))
        AND EXISTS (SELECT 1 FROM marketplace_sellers s JOIN customer_profiles c ON c.user_id = s.user_id
                     WHERE s.user_id = l.seller_id AND c.erased_at IS NULL)`;
      const feedExpected = ids(
        await db().execute(
          sql`SELECT l.id FROM listings l WHERE ${visible} ORDER BY l.created_at DESC, l.id DESC`,
        ),
      );
      const searchExpected = ids(
        await db().execute(
          sql`SELECT l.id FROM listings l WHERE ${visible}
                AND (l.title || ' ' || l.description) ILIKE '%bike%'
              ORDER BY l.created_at DESC, l.id DESC`,
        ),
      );
      const nearExpected = ids(
        await db().execute(
          sql`SELECT l.id FROM listings l
               CROSS JOIN LATERAL (SELECT round(ST_Distance(l.area_point,
                 ST_SetSRID(ST_MakePoint(${CAMDEN.lng}, ${CAMDEN.lat}), 4326)::geography))::integer AS m) d
               WHERE ${visible} AND d.m <= ${NEAR_RADIUS_M}
               ORDER BY d.m, l.id DESC`,
        ),
      );
      const scaleLive = await db().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM listings l WHERE l.title LIKE '% no. %' AND ${visible}`,
      );
      // The set is the size the task names: ~10,000 live listings, after the noise above is taken out.
      expect(scaleLive[0]?.n ?? 0).toBeGreaterThan(9_000);
      expect(searchExpected.length).toBeGreaterThan(500);
      expect(nearExpected.length).toBeGreaterThan(5_000);

      const scope: MarketViewer = mintCustomerScope({ userId: viewer.id });
      const q = (over: Partial<MarketQuery>) => (cursor: string | null) => ({
        search: null,
        category: null,
        ...over,
        cursor,
      });
      const walks: Record<string, { got: Walk; expected: string[] }> = {
        feed: {
          got: await walk((c) => loadMarketFeed(scope, q({})(c)), 1_000),
          expected: feedExpected,
        },
        "search 'bike'": {
          got: await walk((c) => loadMarketFeed(scope, q({ search: "bike" })(c)), 1_000),
          expected: searchExpected,
        },
        "near me (Camden, 25 km)": {
          got: await walk((c) => loadNearListings(scope, CAMDEN, q({})(c)), 1_000),
          expected: nearExpected,
        },
      };

      const lines: string[] = [];
      const failures: string[] = [];
      for (const [name, { got, expected }] of Object.entries(walks)) {
        const dupes = got.ids.length - new Set(got.ids).size;
        const pageP95 = p95(got.ms);
        // Depth must not slow a page (keyset, not offset): the median of the first and last tenth of the pages.
        const tenth = Math.max(1, Math.floor(got.ms.length / 10));
        const median = (xs: number[]) =>
          [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
        const [early, late] = [median(got.ms.slice(0, tenth)), median(got.ms.slice(-tenth))];
        lines.push(
          `${name}: ${String(got.ids.length)} listings in ${String(got.pages)} pages (expected ${String(expected.length)}), ` +
            `duplicates ${String(dupes)}, page read p95 ${pageP95.toFixed(1)} ms, max ${Math.max(...got.ms).toFixed(1)} ms, ` +
            `median first/last tenth ${early.toFixed(1)}/${late.toFixed(1)} ms`,
        );
        if (dupes > 0) failures.push(`${name}: ${String(dupes)} duplicates`);
        if (!(pageP95 < LIMIT_MS)) failures.push(`${name}: page read p95 ${pageP95.toFixed(1)} ms`);
        // KI-256: the feed's first pages must not read every live listing. A keyset read stops at its LIMIT, so the
        // first tenth costs about what the last does (before the fix: 181 ms vs 20 ms at this size).
        if (name === "feed" && !(early <= Math.max(2 * late, late + 15)))
          failures.push(
            `feed: first pages slower than deep ones (median ${early.toFixed(1)} vs ${late.toFixed(1)} ms, KI-256)`,
          );
        // No gap and the cursor's order: exactly the live set, in the order the rule sorts it.
        expect(got.ids, name).toEqual(expected);
      }
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p4-10-market-feed-scale.txt", `${lines.join("\n")}\n`);
      writeFileSync(
        ".artifacts/p4-10-market-feed-scale-pages.json",
        JSON.stringify(
          Object.fromEntries(Object.entries(walks).map(([k, w]) => [k, w.got.ms.map(Math.round)])),
        ),
      );
      console.warn(`[scale] C-216 Market paging\n${lines.join("\n")}`);
      expect(failures).toEqual([]);
    },
  );
});
