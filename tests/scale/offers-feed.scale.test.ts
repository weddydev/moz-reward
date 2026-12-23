import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mintCustomerScope, publicScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { type FeedFilter, type FeedScope, readFeed } from "@/server/repos/offers-feed";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";
import { explainAs, recordStatements, type SeenStatement, unkeyedScans } from "../support/explain";

/**
 * P3-05 acceptance: feed server time p95 < 200 ms on 5k live offers (500 shops around London) for the default feed,
 * search, a category and near me, as a visitor and as a signed-in member, with index scans. No cache: `readFeed` is
 * the read behind it; its statement is EXPLAINed under the role and RLS settings it ran with, and the two definers'
 * bodies as their owner `moz_rls` (KI-358). Opt-in: `pnpm test:scale tests/scale/offers-feed.scale.test.ts`.
 */
const SHOPS = 500;
const PER_SHOP = 10;
const RUNS = 60;
const LIMIT_MS = 200;

describe("[P3-05] the offers feed on 5k live offers", () => {
  it(
    `[P3-05] p95 < ${String(LIMIT_MS)} ms for every query, on index scans`,
    { timeout: 10 * 60_000 },
    async () => {
      const seedShop = await makeShop();
      await db().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`
          CREATE TEMP TABLE scale_s ON COMMIT DROP AS
          SELECT gen_random_uuid() AS id, gen_random_uuid() AS upload_id, g FROM generate_series(1, ${SHOPS}) g`);
        await tx.execute(sql`
          INSERT INTO shops (id, slug, shop_code, name, category, status, location)
          SELECT id, 'scale-' || id, translate(lpad(g::text, 6, '0'), '0123456789', 'ABCDEFGHJK'),
                 (ARRAY['Corner','Harbour','Velvet','Juniper','Copper'])[1 + g % 5] || ' Place ' || g,
                 (ARRAY['cafe','restaurant','pub','barber','retail'])[1 + g % 5], 'active',
                 ST_SetSRID(ST_MakePoint(-0.12 + (random() - 0.5) * 0.6, 51.5 + (random() - 0.5) * 0.4), 4326)::geography
            FROM scale_s`);
        await tx.execute(sql`
          INSERT INTO uploads (id, shop_id, purpose, content_type, size, status, expires_at, etag, submitted_at, processed_at, variants)
          SELECT upload_id, id, 'offer_banner', 'image/png', 1000, 'ready', now(), '"e"', now(), now(),
                 '[{"format":"webp","width":1280,"height":720,"key":"public/x.webp"}]'::jsonb FROM scale_s`);
        await tx.execute(sql`
          INSERT INTO offers (id, shop_id, kind, status, title, description, banner_upload_id, starts_at, ends_at, audience)
          SELECT gen_random_uuid(), s.id, 'shop', 'live',
                 (ARRAY['Free cookie','Half price lunch','Second pint','Late cut','Gift wrap'])[1 + o % 5] || ' ' || s.g,
                 'Scale offer', s.upload_id, now() - random() * interval '20 days', now() + interval '8 days',
                 (CASE WHEN o % 10 = 0 THEN 'members' ELSE 'all' END)::offer_audience
            FROM scale_s s, generate_series(1, ${PER_SHOP}) o`);
      });
      for (const t of ["shops", "offers", "uploads"]) await db().execute(sql.raw(`ANALYZE ${t}`));

      const user = await makeUser();
      await makeCustomerProfile(user.id);
      await makeMembership(user.id, seedShop.id);
      const scopes: Record<string, FeedScope> = {
        visitor: publicScope("offers feed scale test"),
        member: mintCustomerScope({ userId: user.id }),
      };
      const queries: Record<string, Partial<FeedFilter>> = {
        default: {},
        search: { pattern: "%cookie 42%" },
        "search by shop": { pattern: "%juniper%" },
        category: { category: "cafes" },
        "near me": { near: { lat: 51.5, lng: -0.12 } },
      };
      const lines: string[] = [];
      const failures: string[] = [];
      let feedRead: SeenStatement | null = null;
      for (const [who, scope] of Object.entries(scopes)) {
        for (const [name, over] of Object.entries(queries)) {
          const filter: FeedFilter = { now: new Date(), limit: 21, ...over };
          expect((await readFeed(scope, filter)).length, name).toBeGreaterThan(0);
          const ms: number[] = [];
          for (let i = 0; i < RUNS; i++) {
            const t0 = performance.now();
            await readFeed(scope, filter);
            ms.push(performance.now() - t0);
          }
          ms.sort((a, b) => a - b);
          const p95 = ms[Math.floor(RUNS * 0.95)] ?? Number.NaN;
          lines.push(`--- ${who}, ${name}: p95 ${p95.toFixed(1)} ms ---`);
          if (!(p95 < LIMIT_MS)) failures.push(`${who}, ${name}: p95 ${p95.toFixed(1)} ms`);

          const main = (await recordStatements(() => readFeed(scope, filter))).find((q) =>
            q.query.includes('inner join "shops"'),
          );
          if (!main) throw new Error("feed statement not captured");
          feedRead ??= main;
          const text = await explainAs(main, { analyze: 0 });
          lines.push(text);
          if (!/Index (Only )?Scan|Bitmap Index Scan/.test(text))
            failures.push(`${who}, ${name}: no index scan`);
          const forced = await explainAs(main, { forceIndex: true });
          for (const scan of unkeyedScans(forced, ["offers", "shops"]))
            failures.push(`${who}, ${name}: unkeyed: ${scan}`);
        }
      }
      if (!feedRead) throw new Error("no feed read recorded");
      // The two definers' bodies can use their own indexes, named (P3-14, P3-B close L152: a bare "Index Scan" match
      // also passed on any other index). Sequential scans are off for this check only: 5k short titles fit in ~120
      // pages, where a scan is rightly cheaper; the index matters as the table grows. At 5k the planner also prefers
      // the live-status btrees to the trigram index for the title body, so those are set aside inside the check's own
      // rolled-back transaction: the question is whether the trigram index can serve the ILIKE.
      for (const [name, { body, index, without }] of Object.entries({
        "near body": {
          body: `SELECT s.id FROM shops s WHERE ST_DWithin(s.location, ST_SetSRID(ST_MakePoint(-0.12, 51.5), 4326)::geography, 5000)`,
          index: "shops_location_gist",
          without: [],
        },
        "title search body": {
          body: `SELECT o.id FROM offers o WHERE o.status = 'live' AND o.title ILIKE '%cookie 42%'`,
          index: "offers_title_trgm_idx",
          without: ["offers_shop_status_ends_idx", "offers_live_starts_idx"],
        },
      })) {
        const plan = await explainAs(
          { ...feedRead, query: body, params: [] },
          { as: "moz_rls", forceIndex: true, without },
        );
        lines.push(`--- ${name} ---`, plan);
        if (!new RegExp(`Index (Only )?Scan (using|on) ${index}\\b`).test(plan))
          failures.push(`${name}: not on ${index}`);
      }
      mkdirSync(".artifacts", { recursive: true });
      writeFileSync(".artifacts/p3-05-offers-feed-explain.txt", lines.join("\n"));
      process.stderr.write(`${lines.filter((l) => l.startsWith("---")).join("\n")}\n`);
      expect(failures).toEqual([]);
    },
  );
});
