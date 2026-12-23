import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { privateOfferInput } from "@/features/offers/input";
import { inJobProcess, mintShopScope, type ShopScope } from "@/server/authz/scope";
import { dbAs, type Transaction } from "@/server/db/client";
import {
  LOAD_CUSTOMER_ID_LIKE,
  LOAD_SCAN_SHOP_INDEX,
  loadId,
  loadShopId,
  optInLoadMembers,
} from "@/server/db/load-seed";
import { offers } from "@/server/db/schema";
import { env } from "@/server/env";
import { transaction, withScope } from "@/server/repos/_base";
import { inSegment, memberAcceptsMarketing, PRIVATE_OFFER_CAP } from "@/server/repos/marketing";
import { sendPrivateOffer } from "@/server/services/private-offers";
import type { LoadSeedIo } from "./load-seed-main";

/**
 * P3-14 step K (criterion 3; security design check 9 Dec, APPROVE WITH CHANGES; DECISIONS 9 Dec "P3-14 K load
 * offers"): `load-seed offers`, in the worker container after `seed`, gives the k6 smoke offers to claim. CLI-only,
 * like load-fanout.ts (nothing under `src/` imports it; a unit test proves it), behind the CLI's gate
 * (`APP_ENV=staging` + `LOAD_SEED_ALLOWED=1`).
 *
 * Staging has no object storage (KI-235) and a published shop offer needs a banner, so these are **private** offers
 * (no banner), the scan shop's own kind of targeted offer:
 * 1. Opts the scan shop's load members in to its offers and news, as a settings change would (`optInLoadMembers`).
 * 2. Counts, read-only, the members the send will reach (consent + segment `new`, the send job's own rules): refuses
 *    with no load member (finding 2: `new` is "joined this London month", so an old seed would reach no one) and with
 *    any non-load member (review LOW 2: a real account must never get load-test offers).
 * 3. Sends {@link PRIVATE_OFFER_CAP} private offers (a member may receive no more in 7 days, finding 1) to segment
 *    `new` as the scan shop's load owner through the real service (`sendPrivateOffer`: permission, plan wall, offer
 *    window, audit and outbox rows) in an owner-scoped transaction under RLS. Idempotent by title.
 * 4. Polls read-only until the running worker's `notifications:private-offer` job has delivered every one, or the
 *    hard stop: PASS / FAIL with counts only, never an id, name or email.
 */

/** The environments where the CLI may act as the scan shop's load owner (never production; the CLI allows staging only). */
const OFFERS_ENVS: ReadonlySet<string> = new Set(["staging", "test"]);

/** Its titles: the idempotency key (a re-run sends only the missing ones). */
export const LOAD_OFFER_TITLES: readonly string[] = Array.from(
  { length: PRIVATE_OFFER_CAP },
  (_, i) => `Load test offer ${String(i + 1)}`,
);

export const OFFERS_POLL_MS = 2_000;
export const OFFERS_STOP_MS = 120_000;

/**
 * The scan shop's load owner. No argument: it always names that one load shop and its first load owner, so no caller
 * can point it elsewhere. Throws outside staging/test and in any process but the worker. The scope carries no session or second
 * factor: RLS (`app_in_shop()`) and `canManageOffers` re-check the owner's live team row, so with no seed it writes
 * nothing. Module-private: its one caller is `sendLoadOffers` (security design check 9 Dec; a unit test pins it).
 */
function loadOffersOwnerScope(): ShopScope {
  const appEnv = env().APP_ENV;
  if (!OFFERS_ENVS.has(appEnv))
    throw new Error(
      `the load offers owner scope is for staging and tests only (APP_ENV=${appEnv})`,
    );
  if (!inJobProcess()) throw new Error("load offers run in the worker only");
  return mintShopScope({
    userId: loadId("staff", 0),
    shopId: loadShopId(LOAD_SCAN_SHOP_INDEX),
    role: "owner",
  });
}

const readOnly = <T>(fn: (q: Transaction) => Promise<T>): Promise<T> =>
  dbAs("system").transaction(fn, { accessMode: "read only" });

const loadUser = sql`m.user_id::text LIKE ${LOAD_CUSTOMER_ID_LIKE}`;

/** Current members of the scan shop the send reaches now (offers consent, segment `new`): load ones and others. */
export async function loadOffersAudience(now: Date): Promise<{ load: number; others: number }> {
  const shopId = loadShopId(LOAD_SCAN_SHOP_INDEX);
  return readOnly(async (q) => {
    const [row] = [
      ...(await q.execute<{ load: string; others: string }>(sql`
        SELECT count(*) FILTER (WHERE ${loadUser}) AS load, count(*) FILTER (WHERE NOT ${loadUser}) AS others
          FROM memberships m
         WHERE m.shop_id = ${shopId}::uuid AND ${memberAcceptsMarketing(false, "offers")}
           AND ${inSegment("new", shopId, now)}`)),
    ];
    return { load: Number(row?.load ?? 0), others: Number(row?.others ?? 0) };
  });
}

/** Sends the missing load offers as the owner, through the service (what the action's handler runs). */
export async function sendLoadOffers(now: Date): Promise<{ sent: number; offerIds: string[] }> {
  const scope = loadOffersOwnerScope();
  const have = await withScope(scope, (q) =>
    q
      .select({ id: offers.id, title: offers.title })
      .from(offers)
      .where(
        and(
          eq(offers.shopId, scope.shopId),
          eq(offers.audience, "private"),
          eq(offers.status, "live"),
          inArray(offers.title, [...LOAD_OFFER_TITLES]),
        ),
      ),
  );
  const offerIds = have.map((h) => h.id);
  let sent = 0;
  for (const title of LOAD_OFFER_TITLES) {
    if (have.some((h) => h.title === title)) continue;
    // The action's own input schema first (finding 5), as the fan-out timer does.
    const { shopId: _shop, ...input } = privateOfferInput.parse({
      shopId: scope.shopId,
      title,
      description: "Staging load test (P3-14). Please ignore this offer.",
      terms: "",
      endsAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      ageRestricted: false,
      target: { segment: "new" },
    });
    const { offerId } = await transaction(scope, (tx) =>
      sendPrivateOffer(scope, { ...input, ip: "127.0.0.1" }, tx, now),
    );
    offerIds.push(offerId);
    sent += 1;
  }
  return { sent, offerIds };
}

/** Deliveries so far: private offer rows of these offers held by load members. */
export async function loadOfferDeliveries(offerIds: readonly string[]): Promise<number> {
  if (offerIds.length === 0) return 0;
  return readOnly(async (q) => {
    const [row] = [
      ...(await q.execute<{ n: string }>(sql`
        SELECT count(*) AS n FROM private_offers p JOIN memberships m ON m.id = p.membership_id
         WHERE p.offer_id = ANY (string_to_array(${offerIds.join(",")}, ',')::uuid[]) AND ${loadUser}`)),
    ];
    return Number(row?.n ?? 0);
  });
}

export type OffersDeps = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  stopMs?: number;
};

/** `load-seed offers`: 0 PASS, 1 FAIL or nothing to send to (a throw = failed during the send; safe to re-run). */
export async function runLoadOffers(io: LoadSeedIo, deps: OffersDeps = {}): Promise<number> {
  // Elapsed time only (monotonic); the send and the segment use the wall clock.
  const now = deps.now ?? (() => performance.now());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = deps.pollMs ?? OFFERS_POLL_MS;
  const stopMs = deps.stopMs ?? OFFERS_STOP_MS;

  const optedIn = await optInLoadMembers(dbAs("system"));
  const at = new Date();
  const audience = await loadOffersAudience(at);
  if (audience.load < 1) {
    io.error(
      "load-offers: no load member at the scan shop accepts offers in segment `new`: run `seed` first (a fresh one this month)",
    );
    return 1;
  }
  // A real account at the load shop would get "Please ignore" offers: refuse before any send (review LOW 2).
  if (audience.others > 0) {
    io.error(
      `load-offers: ${String(audience.others)} non-load member(s) at the scan shop accept offers: nothing sent (they would receive load-test offers)`,
    );
    return 1;
  }
  io.log(
    `load-offers: ${String(optedIn)} load member(s) opted in now, ${String(audience.load)} accept offers; ${String(audience.others)} other member(s) at the scan shop`,
  );
  const { sent, offerIds } = await sendLoadOffers(at);
  io.log(`load-offers: sent ${String(sent)} private offer(s)`);
  const expected = audience.load * offerIds.length;
  const started = now();
  for (;;) {
    const delivered = await loadOfferDeliveries(offerIds);
    if (delivered >= expected) {
      io.log(`load-offers: PASS ${String(delivered)}/${String(expected)} deliveries`);
      return 0;
    }
    if (now() - started >= stopMs) {
      io.log(
        `load-offers: FAIL ${String(delivered)}/${String(expected)} deliveries after ${String(Math.round(stopMs / 1000))} s (${
          delivered === 0 ? "no member received an offer" : "some members received none"
        })`,
      );
      return 1;
    }
    await sleep(pollMs);
  }
}
