import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { mintCustomerScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  LOAD_ID_PREFIX,
  LOAD_SCAN_SHOP_INDEX,
  type LoadSizes,
  loadId,
  loadShopId,
  removeLoadSeed,
} from "@/server/db/load-seed";
import { outbox } from "@/server/db/schema";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { startRelay } from "@/server/jobs/relay";
import { startWorkers } from "@/server/jobs/worker";
import { transaction } from "@/server/repos/_base";
import { PRIVATE_OFFER_CAP } from "@/server/repos/marketing";
import { claimOffer } from "@/server/services/offer-claims";
import { loadSeedMain } from "../../scripts/lib/load-seed-main";

/**
 * P3-14 step K (criterion 3; security design check 9 Dec, APPROVE WITH CHANGES): `load-seed offers` gives the scan
 * shop's load members offers to claim in the k6 smoke. Staging has no object storage (KI-235), so they are private
 * offers (no banner), sent by the scan shop's load owner through the real service; the real relay and
 * `notifications` worker deliver them, as on staging. Small sizes: 2 shops, 10 customers → 5 scan-shop members.
 */
const SIZES: LoadSizes = { shops: 2, customers: 10, staff: 2, owners: 1 };
const MEMBERS = 5;
/** Any valid wording hash for hand-written consent rows (sha256 hex). */
const HASH = "0".repeat(64);
const STAGING = { appEnv: "staging", flag: "1" } as const;
const SHOP = loadShopId(LOAD_SCAN_SHOP_INDEX);
const OWNER = loadId("staff", 0);

type Lines = { log: string[]; error: string[] };
async function cli(
  argv: string[],
  env: { appEnv: string | undefined; flag: string | undefined } = STAGING,
): Promise<Lines & { rc: number }> {
  const lines: Lines = { log: [], error: [] };
  const rc = await loadSeedMain(
    argv,
    env,
    { log: (l) => lines.log.push(l), error: (l) => lines.error.push(l) },
    async () => {},
    SIZES,
    undefined,
    { pollMs: 100, stopMs: 30_000 },
  );
  return { rc, ...lines };
}

async function one<T>(query: ReturnType<typeof sql>): Promise<T> {
  const [row] = [...((await db().execute(query)) as unknown as Iterable<T>)];
  return row as T;
}

const loadOffers = () =>
  one<{ n: number }>(sql`SELECT count(*)::int AS n FROM offers WHERE shop_id = ${SHOP}::uuid`).then(
    (r) => r.n,
  );

const stop: (() => Promise<void>)[] = [];
function runWorker(): void {
  const relay = startRelay({ intervalMs: 50 });
  const workers = startWorkers(["notifications"]);
  stop.push(
    () => relay.stop(),
    () => workers.close(),
  );
}

beforeEach(async () => {
  // The relay below dispatches whatever is pending in this database: only this file's rows.
  await db().delete(outbox);
  await getQueue("notifications").obliterate({ force: true });
});

afterEach(async () => {
  await Promise.all(stop.splice(0).map((s) => s()));
  await removeLoadSeed(dbAs("system"));
  await db().execute(sql`DELETE FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
});

afterAll(async () => {
  await closeQueues();
});

describe("[P3-14] load seed: the scan shop's load offers (step K, criterion 3)", () => {
  it("[P3-14] refused outside staging or without LOAD_SEED_ALLOWED=1; nothing written", async () => {
    await cli(["seed"]);
    for (const env of [
      { appEnv: "test", flag: "1" },
      { appEnv: "production", flag: "1" },
      { appEnv: "staging", flag: undefined },
    ]) {
      const out = await cli(["offers"], env);
      expect(out.rc, env.appEnv).toBe(2);
      expect(out.error[0]).toMatch(/refused/);
    }
    expect(await loadOffers()).toBe(0);
  });

  it("[P3-14] with no load seed it sends nothing and fails", async () => {
    const out = await cli(["offers"]);
    expect(out.rc).toBe(1);
    expect(out.error[0]).toMatch(/no load member .*run `seed` first/);
    expect(await loadOffers()).toBe(0);
  });

  it(
    "[P3-14] opts the members in (settings consent), sends the cap's worth of private offers as the owner; delivered to every member; twice = same",
    { timeout: 60_000 },
    async () => {
      await cli(["seed"]);
      runWorker();
      const out = await cli(["offers"]);
      expect(out.error).toEqual([]);
      expect(out.rc, out.log.join("\n")).toBe(0);
      expect(out.log[0]).toBe(
        `load-offers: ${String(MEMBERS)} load member(s) opted in now, ${String(MEMBERS)} accept offers; 0 other member(s) at the scan shop`,
      );
      expect(out.log).toContain(`load-offers: sent ${String(PRIVATE_OFFER_CAP)} private offer(s)`);
      expect(out.log.at(-1)).toBe(
        `load-offers: PASS ${String(PRIVATE_OFFER_CAP * MEMBERS)}/${String(PRIVATE_OFFER_CAP * MEMBERS)} deliveries`,
      );
      // Counts only: no id or email in anything it printed.
      expect(out.log.join("\n")).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);

      // The record a settings change writes (finding 3): the member as actor, the current wording, source settings.
      const consents = await one<{ n: number; ok: number }>(sql`
        SELECT count(*)::int AS n,
               count(*) FILTER (WHERE c.opted_in AND c.source = 'settings' AND c.actor_id = c.user_id
                 AND c.wording_version = ${MARKETING_CONSENT_VERSION})::int AS ok
          FROM marketing_consents c WHERE c.shop_id = ${SHOP}::uuid`);
      expect(consents).toEqual({ n: MEMBERS, ok: MEMBERS });
      const offers = await one<{ n: number; priv: number; owner: number; delivered: number }>(sql`
        SELECT count(*)::int AS n,
               count(*) FILTER (WHERE o.audience = 'private' AND o.status = 'live')::int AS priv,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM audit_logs l WHERE l.action = 'offer.private_sent'
                 AND l.entity_id = o.id::text AND l.actor_id = ${OWNER}::uuid))::int AS owner,
               (SELECT count(*)::int FROM private_offers p WHERE p.shop_id = ${SHOP}::uuid) AS delivered
          FROM offers o WHERE o.shop_id = ${SHOP}::uuid`);
      expect(offers).toEqual({
        n: PRIVATE_OFFER_CAP,
        priv: PRIVATE_OFFER_CAP,
        owner: PRIVATE_OFFER_CAP,
        delivered: PRIVATE_OFFER_CAP * MEMBERS,
      });

      // A re-run sends nothing new and writes no new consent row (append-only table).
      const again = await cli(["offers"]);
      expect(again.rc, again.log.join("\n")).toBe(0);
      expect(again.log[0]).toBe(
        `load-offers: 0 load member(s) opted in now, ${String(MEMBERS)} accept offers; 0 other member(s) at the scan shop`,
      );
      expect(again.log).toContain("load-offers: sent 0 private offer(s)");
      expect(await loadOffers()).toBe(PRIVATE_OFFER_CAP);
      expect(
        (
          await one<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM marketing_consents WHERE shop_id = ${SHOP}::uuid`,
          )
        ).n,
      ).toBe(MEMBERS);
    },
  );

  it(
    "[P3-14] remove (as moz_worker) after real claims and codes: clean, no offer, claim or code left (finding 4)",
    { timeout: 60_000 },
    async () => {
      await cli(["seed"]);
      runWorker();
      expect((await cli(["offers"])).rc).toBe(0);
      const target = await one<{ userId: string; offerId: string }>(sql`
        SELECT m.user_id AS "userId", p.offer_id AS "offerId" FROM private_offers p
          JOIN memberships m ON m.id = p.membership_id WHERE p.shop_id = ${SHOP}::uuid LIMIT 1`);
      const customer = mintCustomerScope({ userId: target.userId });
      await transaction(customer, (tx) => claimOffer(customer, target.offerId, tx));
      const before = await one<{ claims: number; codes: number }>(sql`
        SELECT (SELECT count(*)::int FROM offer_claims WHERE shop_id = ${SHOP}::uuid) AS claims,
               (SELECT count(*)::int FROM redemption_codes WHERE shop_id = ${SHOP}::uuid) AS codes`);
      expect(before.claims).toBe(1);
      expect(before.codes).toBeGreaterThanOrEqual(1);

      const removed = await cli(["remove"]);
      expect(removed.rc, removed.log.join("\n")).toBe(0);
      expect(removed.log[0]).toMatch(/^load-seed: removed; left \{"users":0,"shops":0,/);
      const left = await one<{ offers: number; claims: number; codes: number; priv: number }>(sql`
        SELECT (SELECT count(*)::int FROM offers WHERE shop_id = ${SHOP}::uuid) AS offers,
               (SELECT count(*)::int FROM offer_claims WHERE shop_id = ${SHOP}::uuid) AS claims,
               (SELECT count(*)::int FROM redemption_codes WHERE shop_id = ${SHOP}::uuid) AS codes,
               (SELECT count(*)::int FROM private_offers WHERE shop_id = ${SHOP}::uuid) AS priv`);
      expect(left).toEqual({ offers: 0, claims: 0, codes: 0, priv: 0 });
    },
  );

  it("[P3-14] a delivery that never happens (no worker) stops with FAIL and its counts, never a pass", async () => {
    await cli(["seed"]);
    // No relay or worker: nothing is delivered. A fake clock walks to the hard stop at once.
    const lines: string[] = [];
    let t = 0;
    const rc = await loadSeedMain(
      ["offers"],
      STAGING,
      { log: (l) => lines.push(l), error: (l) => lines.push(l) },
      async () => {},
      SIZES,
      undefined,
      {
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
        pollMs: 2_000,
        stopMs: 120_000,
      },
    );
    expect(rc).toBe(1);
    expect(lines.at(-1)).toBe(
      `load-offers: FAIL 0/${String(PRIVATE_OFFER_CAP * MEMBERS)} deliveries after 120 s (no member received an offer)`,
    );
  });

  it(
    "[P3-14] a member's recorded opt-out is never reversed (review LOW 1): no consent row, not in the audience",
    { timeout: 60_000 },
    async () => {
      await cli(["seed"]);
      runWorker();
      const [first] = [
        ...((await db().execute(sql`
        SELECT m.id FROM memberships m WHERE m.shop_id = ${SHOP}::uuid ORDER BY m.id LIMIT 1`)) as unknown as Iterable<{
          id: string;
        }>),
      ];
      if (!first) throw new Error("no member");
      // A recorded opt-out: the flag and its consent row, as a settings change writes them.
      await db().transaction(async (tx) => {
        await tx.execute(
          sql`UPDATE memberships SET marketing_opt_in = false WHERE id = ${first.id}::uuid`,
        );
        await tx.execute(sql`
        INSERT INTO marketing_consents (id, membership_id, user_id, shop_id, opted_in, source, wording_version, wording_hash, actor_id)
        SELECT ${newId()}::uuid, m.id, m.user_id, m.shop_id, false, 'settings', ${MARKETING_CONSENT_VERSION}, ${HASH}, m.user_id
          FROM memberships m WHERE m.id = ${first.id}::uuid`);
      });
      const out = await cli(["offers"]);
      expect(out.log[0]).toBe(
        `load-offers: ${String(MEMBERS - 1)} load member(s) opted in now, ${String(MEMBERS - 1)} accept offers; 0 other member(s) at the scan shop`,
      );
      const kept = await one<{ opt: boolean; consents: number }>(sql`
      SELECT m.marketing_opt_in AS opt,
             (SELECT count(*)::int FROM marketing_consents c WHERE c.membership_id = m.id) AS consents
        FROM memberships m WHERE m.id = ${first.id}::uuid`);
      expect(kept).toEqual({ opt: false, consents: 1 });
      expect(out.rc, out.log.join("\n")).toBe(0);
      expect(out.log.at(-1)).toBe(
        `load-offers: PASS ${String(PRIVATE_OFFER_CAP * (MEMBERS - 1))}/${String(PRIVATE_OFFER_CAP * (MEMBERS - 1))} deliveries`,
      );
    },
  );

  it("[P3-14] a non-load account that would receive the offers stops the run before any send (review LOW 2)", async () => {
    await cli(["seed"]);
    const user = newId();
    await db().execute(sql`
      INSERT INTO users (id, name, email, email_verified) VALUES (${user}::uuid, 'Real Person', ${`real-${user}@example.com`}, true)`);
    await db().transaction(async (tx) => {
      const membership = newId();
      await tx.execute(sql`
        INSERT INTO memberships (id, user_id, shop_id, marketing_opt_in) VALUES (${membership}::uuid, ${user}::uuid, ${SHOP}::uuid, true)`);
      await tx.execute(sql`
        INSERT INTO marketing_consents (id, membership_id, user_id, shop_id, opted_in, source, wording_version, wording_hash, actor_id)
        VALUES (${newId()}::uuid, ${membership}::uuid, ${user}::uuid, ${SHOP}::uuid, true, 'join', ${MARKETING_CONSENT_VERSION}, ${HASH}, ${user}::uuid)`);
    });
    try {
      const out = await cli(["offers"]);
      expect(out.rc).toBe(1);
      expect(out.error.at(-1)).toBe(
        "load-offers: 1 non-load member(s) at the scan shop accept offers: nothing sent (they would receive load-test offers)",
      );
      expect(out.error.join("\n")).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(await loadOffers()).toBe(0);
    } finally {
      await db().execute(sql`DELETE FROM users WHERE id = ${user}::uuid`);
    }
  });

  it("[P3-14] the database re-checks the owner: with the owner's team row gone nothing is sent", async () => {
    await cli(["seed"]);
    // A shop must keep an owner (shop_staff_last_owner): another load account takes over, then the load owner goes.
    const other = loadId("staff", 1);
    await db().execute(
      sql`UPDATE shop_staff SET role = 'owner', per_award_limit = NULL WHERE user_id = ${other}::uuid`,
    );
    await db().execute(sql`DELETE FROM shop_staff WHERE user_id = ${OWNER}::uuid`);
    await expect(cli(["offers"])).rejects.toThrow();
    expect(await loadOffers()).toBe(0);
    expect(
      (
        await one<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM outbox WHERE queue = 'notifications'`,
        )
      ).n,
    ).toBe(0);
  });
});
