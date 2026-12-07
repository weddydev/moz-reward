import { mkdirSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { TransactionRollbackError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { mintCustomerScope, publicScope } from "@/server/authz/scope";
import { observeQueries, testOwnerDb as db } from "@/server/db/client";
import { transaction } from "@/server/repos/_base";
import { type FeedFilter, type FeedScope, readFeed } from "@/server/repos/offers-feed";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-05 acceptance: feed server time p95 < 200 ms on 5k live offers (500 shops around London) for the default feed,
 * search, a category and near me, as a visitor and as a signed-in member, with index scans. No cache: `readFeed` is
 * the read behind it. Opt-in: `pnpm test:scale tests/scale/offers-feed.scale.test.ts`.
 */
const SHOPS = 500;
const PER_SHOP = 10;
const RUNS = 60;
const LIMIT_MS = 200;

const literal = (v: unknown): string => {
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `'{${v.map(String).join(",")}}'`;
  return `'${String(v).replaceAll("'", "''")}'`;
};
const inline = (text: string, params: readonly unknown[]): string =>
  text.replace(/\$(\d+)/g, (_, n: string) => literal(params[Number(n) - 1]));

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

          const sent: { text: string; params: readonly unknown[] }[] = [];
          const stop = observeQueries((text, params) => {
            if (text.includes('inner join "shops"')) sent.push({ text, params });
          });
          await readFeed(scope, filter).finally(stop);
          const main = sent[0];
          if (!main) throw new Error("feed statement not captured");
          const plan = await transaction(scope, (tx) =>
            tx.execute<Record<string, string>>(
              sql.raw(`EXPLAIN (ANALYZE) ${inline(main.text, main.params)}`),
            ),
          );
          const text = [...plan].map((r) => r["QUERY PLAN"]).join("\n");
          lines.push(text);
          if (!/Index (Only )?Scan|Bitmap Index Scan/.test(text))
            failures.push(`${who}, ${name}: no index scan`);
        }
      }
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
        let plan = "";
        await db()
          .transaction(async (tx) => {
            await tx.execute(sql`SET LOCAL enable_seqscan = off`);
            for (const other of without) await tx.execute(sql.raw(`DROP INDEX ${other}`));
            const rows = await tx.execute<Record<string, string>>(sql.raw(`EXPLAIN ${body}`));
            plan = [...rows].map((r) => r["QUERY PLAN"]).join("\n");
            tx.rollback();
          })
          .catch((err: unknown) => {
            if (!(err instanceof TransactionRollbackError)) throw err;
          });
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
