import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { type ShopCode, type ShopId, parseShopId } from "@/lib/brand";
import { normaliseShopCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import { TEMPLATES } from "@/lib/loyalty/programme";
import { MARKETING_CONSENT_VERSION, marketingConsentText } from "@/lib/marketing-consent";
import type { ShopStatus } from "@/lib/plan-state";
import { recordAudit } from "@/server/services/audit";
import { loyaltyPrograms, shopStaff, shops, users } from "./schema";
import type { Database, Transaction } from "./client";

/**
 * Load-test data (P2-16 step H, AC4; design check DECISIONS "P2-16 H"). Staging only: `scripts/load-seed.ts` runs
 * it inside the staging app container when `APP_ENV=staging` and `LOAD_SEED_ALLOWED=1`; tests call it directly.
 *
 * - **Recognisable.** Every row has a fixed id under {@link LOAD_ID_PREFIX}; every account's email ends in
 *   `@load.invalid`; shop codes and member IDs start with `ZZ`. `--remove` deletes exactly those rows.
 * - **Idempotent.** Inserts use fixed ids and ON CONFLICT DO NOTHING, so a second run adds nothing.
 * - **No credentials.** No password, no TOTP, no passkey, no admin role; staff only in load shops. Nobody can sign
 *   in as a load account: the CLI mints short sessions (`scripts/lib/load-sessions.ts`) and removes them after.
 * - **No mail.** Rows are inserted directly: no outbox job, no notification.
 * - **Plan states without plan rows.** `plans` rows can never be deleted (`plans_no_delete`) and a shop with one
 *   can't be either (FK restrict), so load shops carry their state in `shops.status` only (the plan-state job
 *   keeps a shop with no plan row as it is; DECISIONS "P2-16 H load shops").
 * - Runs as moz_worker (SystemScope). One `load_seed.run` audit row per run, counts only.
 */

/** Every load row's id starts with this (a fixed, recognisable UUID prefix; not a real v7 time). */
export const LOAD_ID_PREFIX = "10ad5eed-";
export const LOAD_EMAIL_DOMAIN = "load.invalid";

export type LoadSizes = {
  shops: number;
  customers: number;
  /** All in the scan shop; the first {@link LoadSizes.owners} are owners. */
  staff: number;
  owners: number;
};

/**
 * The brief's launch tier (P2-16 H): 200 shops, 50,000 members (250 a shop), ~20 staff. No shop applications:
 * `retention_delete_guard` lets one be deleted only 12 months after a rejection, so load applications could never
 * be removed (DECISIONS "P2-16 H build"); the admin list reads staging's own.
 */
export const LOAD_SIZES: Readonly<LoadSizes> = {
  shops: 200,
  customers: 50_000,
  staff: 20,
  owners: 2,
};

/** Customers per insert statement (see `runLoadSeed`). */
const LOAD_BATCH = 2_500;

/** The one active shop the scan and dashboard traffic goes to; all load staff work here. */
export const LOAD_SCAN_SHOP_INDEX = 0;

const OTHER_STATES: readonly ShopStatus[] = [
  "expiring",
  "grace",
  "restricted",
  "suspended",
  "closed",
];

/** Shop index → status: 15 in every 20 active, one in each other plan state (PRODUCT §15); the scan shop active. */
export function loadShopStatus(index: number): ShopStatus {
  return OTHER_STATES[(index % 20) - 15] ?? "active";
}

const KIND = {
  shop: "0000",
  customer: "0001",
  staff: "0002",
  // "0003" was applications (dropped, see LOAD_SIZES); not reused.
  // "0004"/"0005" were memberships and ledger rows (now fresh ids each time); not reused.
};
type Kind = keyof typeof KIND;

export function loadId(kind: Kind, index: number): string {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error("load seed: bad index");
  return `${LOAD_ID_PREFIX}${KIND[kind]}-7000-8000-${index.toString(16).padStart(12, "0")}`;
}

/** A LIKE pattern matching every {@link loadId} of `kind` (and nothing else the app writes: real ids are UUIDv7). */
/** LIKE pattern for every load customer's user id (one source for the load CLIs, review LOW 5). */
export const LOAD_CUSTOMER_ID_LIKE = `${LOAD_ID_PREFIX}0001-%`;

export const loadIdLike = (kind: "shop" | "staff"): string =>
  `${LOAD_ID_PREFIX}${KIND[kind]}-7000-8000-%`;

/** The SQL twin of {@link loadId} for set-based inserts (`g` an integer expression). */
const sqlLoadId = (kind: Kind, g: ReturnType<typeof sql>) =>
  sql`(${`${LOAD_ID_PREFIX}${KIND[kind]}-7000-8000-`} || lpad(to_hex(${g}), 12, '0'))::uuid`;

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `ZZ` + four code characters (30⁴ = 810,000 values): a valid shop code / member ID, never a generated one's twin by design. */
export function loadCode(index: number): string {
  let n = index;
  let out = "";
  for (let i = 0; i < 4; i++) {
    out = ALPHABET.charAt(n % 30) + out;
    n = Math.floor(n / 30);
  }
  if (n > 0) throw new Error("load seed: code index out of range");
  return `ZZ${out}`;
}

/** A load shop's id, typed as one. */
export function loadShopId(index: number): ShopId {
  const id = parseShopId(loadId("shop", index));
  if (id === null) throw new Error("load seed: invalid shop id");
  return id;
}

/** A load shop code, through the same check as a real one (a bad code fails at once). */
function loadShopCode(index: number): ShopCode {
  const code = normaliseShopCode(loadCode(index));
  if (code === null) throw new Error("load seed: invalid shop code");
  return code;
}

const sqlLoadCode = (g: ReturnType<typeof sql>) =>
  sql`('ZZ' || substr(${ALPHABET}, ((${g} / 27000) % 30) + 1, 1) || substr(${ALPHABET}, ((${g} / 900) % 30) + 1, 1)
        || substr(${ALPHABET}, ((${g} / 30) % 30) + 1, 1) || substr(${ALPHABET}, (${g} % 30) + 1, 1))`;

export const loadEmail = (kind: "customer" | "staff", index: number): string =>
  `${kind}-${String(index)}@${LOAD_EMAIL_DOMAIN}`;

export type LoadCounts = {
  /** Every load account (customers and staff): 0 after `remove` means no load session is left either (FK cascade). */
  users: number;
  shops: number;
  customers: number;
  staff: number;
  memberships: number;
  /** Ledger rows of the load memberships that exist now (orphaned rows left by `remove` don't count). */
  ledgerEntries: number;
};

/** What is in the database now (rows recognised by prefix and email domain). */
export async function loadCounts(database: Database | Transaction): Promise<LoadCounts> {
  const prefix = `${LOAD_ID_PREFIX}%`;
  const rows = await database.execute<Record<keyof LoadCounts, string>>(sql`
    SELECT
      (SELECT count(*) FROM users WHERE id::text LIKE ${prefix} OR email LIKE ${`%@${LOAD_EMAIL_DOMAIN}`}) AS "users",
      (SELECT count(*) FROM shops WHERE id::text LIKE ${prefix}) AS "shops",
      (SELECT count(*) FROM customer_profiles WHERE user_id::text LIKE ${prefix}) AS "customers",
      (SELECT count(*) FROM shop_staff WHERE user_id::text LIKE ${prefix}) AS "staff",
      (SELECT count(*) FROM memberships WHERE shop_id::text LIKE ${prefix}) AS "memberships",
      (SELECT count(*) FROM ledger_entries l JOIN memberships m ON m.id = l.membership_id
        WHERE m.shop_id::text LIKE ${prefix}) AS "ledgerEntries"
  `);
  const [row] = [...rows];
  if (!row) throw new Error("load seed: no counts");
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])) as LoadCounts;
}

const like = `${LOAD_ID_PREFIX}%`;

/**
 * Inserts whatever load rows are missing, in one transaction (moz_worker). A load code or email already used by a
 * non-load row is a unique violation: the run stops and changes nothing.
 */
export async function runLoadSeed(
  database: Database,
  S: Readonly<LoadSizes> = LOAD_SIZES,
): Promise<LoadCounts> {
  if (S.shops < 1 || S.staff < S.owners || S.owners < 1 || S.customers < 1)
    throw new Error("load seed: bad sizes");
  const scanShop = loadShopId(LOAD_SCAN_SHOP_INDEX);
  const owner = loadId("staff", 0);
  return database.transaction(async (tx) => {
    await tx
      .insert(shops)
      .values(
        Array.from({ length: S.shops }, (_, i) => ({
          id: loadShopId(i),
          slug: `load-shop-${String(i)}`,
          shopCode: loadShopCode(i),
          name: `Load Shop ${String(i)}`,
          category: "cafe",
          status: loadShopStatus(i),
          // Spread over central London so the map and "nearby" queries have real work to do.
          location: { lng: -0.2 + (i % 20) * 0.01, lat: 51.45 + Math.floor(i / 20) * 0.01 },
        })),
      )
      .onConflictDoNothing({ target: shops.id });

    await tx
      .insert(users)
      .values(
        Array.from({ length: S.staff }, (_, i) => ({
          id: loadId("staff", i),
          name: `Load Staff ${String(i)}`,
          email: loadEmail("staff", i),
          emailVerified: true,
        })),
      )
      .onConflictDoNothing({ target: users.id });
    await tx
      .insert(shopStaff)
      .values(
        Array.from({ length: S.staff }, (_, i) => ({
          shopId: scanShop,
          userId: loadId("staff", i),
          role: i < S.owners ? ("owner" as const) : ("staff" as const),
          perAwardLimit: i < S.owners ? null : 200,
        })),
      )
      .onConflictDoNothing();

    await tx
      .insert(loyaltyPrograms)
      .values(
        Array.from({ length: S.shops }, (_, i) => ({
          shopId: loadShopId(i),
          version: 1,
          ...TEMPLATES.cafe.rules,
          activeFrom: new Date(),
          rewardsFrom: new Date(),
          createdBy: owner,
        })),
      )
      .onConflictDoNothing();

    // Set-based inserts in batches of LOAD_BATCH customers: one statement per batch, not 50,000 round trips, and
    // each well inside the role's statement timeout (the ledger guard runs per row; 50,000 at once took > 5 s).
    const g = sql`g`;
    for (let from = 0; from < S.customers; from += LOAD_BATCH) {
      const to = Math.min(from + LOAD_BATCH, S.customers) - 1;
      const n = to - from + 1;
      await tx.execute(sql`
        INSERT INTO users (id, name, email, email_verified)
        SELECT ${sqlLoadId("customer", g)}, 'Load Customer ' || g, 'customer-' || g || ${`@${LOAD_EMAIL_DOMAIN}`}, true
          FROM generate_series(${from}::int, ${to}::int) AS g
        ON CONFLICT (id) DO NOTHING`);
      await tx.execute(sql`
        INSERT INTO customer_profiles (user_id, full_name, member_id, is_adult_confirmed, adult_confirmed_at, age_declared_at)
        SELECT ${sqlLoadId("customer", g)}, 'Load Customer ' || g, ${sqlLoadCode(g)}, true, now(), now()
          FROM generate_series(${from}::int, ${to}::int) AS g
        ON CONFLICT (user_id) DO NOTHING`);
      // One membership each, 250 per shop; progress below one ingot, opened on the ledger (as the demo seed
      // does). Memberships and ledger rows get fresh ids (UUIDv7, made here) every time they are created, never
      // fixed ones: ledger rows can't be deleted by any role, so after `remove` a load test's rows stay behind,
      // orphaned, and a later seed must not tie new memberships to them (DECISIONS "P2-16 H build").
      const membershipIds = Array.from({ length: n }, () => newId()).join(",");
      const ledgerIds = Array.from({ length: n }, () => newId()).join(",");
      await tx.execute(sql`
        WITH ids AS (SELECT string_to_array(${membershipIds}, ',') AS m, string_to_array(${ledgerIds}, ',') AS l),
        created AS (
          INSERT INTO memberships (id, user_id, shop_id, progress_gold)
          SELECT (ids.m)[g - ${from}::int + 1]::uuid, ${sqlLoadId("customer", g)},
                 ${sqlLoadId("shop", sql`(g % ${S.shops}::int)`)}, (g * 37) % 900 + 1
            FROM generate_series(${from}::int, ${to}::int) AS g, ids
          ON CONFLICT (user_id, shop_id) DO NOTHING
          RETURNING id, shop_id, progress_gold)
        INSERT INTO ledger_entries (id, membership_id, shop_id, type, points, idempotency_key, ref)
        SELECT ((SELECT l FROM ids))[row_number() OVER ()]::uuid, c.id, c.shop_id, 'adjustment', c.progress_gold,
               'opening:' || c.id, jsonb_build_object('reason', 'opening', 'ingots', 0)
          FROM created c`);
    }
    // The audit row commits with the data or not at all.
    const counts = await loadCounts(tx);
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "load_seed.run",
      entity: "load_seed",
      meta: { mode: "seed", ...counts },
    });
    return counts;
  });
}

// ── the fan-out shop (P3-14 criterion 4) ─────────────────────────────────────────────────────────────────────

/**
 * P3-14 criterion 4 (DECISIONS 9 Dec "P3-14 fan-out seed"): one more load shop, outside the launch tier's 0–199, whose
 * members all accepted its offers and news, so one announcement fans out to every one of them. Same recognisable rows
 * (fixed `10ad5eed-` ids, `ZZ` code, `load-shop-` slug, `@load.invalid` emails), so `remove` deletes it with the rest.
 */
export const LOAD_FANOUT_SHOP_INDEX = 900;
/** The fan-out shop's one team member, its owner (no credentials; the fan-out CLI acts as it, scripts/lib/load-fanout.ts). */
export const LOAD_FANOUT_OWNER_INDEX = 900;
/** Members the fan-out shop can have: the criterion's 10,000. */
export const LOAD_FANOUT_MAX = 10_000;
export const LOAD_FANOUT_SHOP_NAME = "Load Fan-out Shop";

export type FanoutSeedCounts = {
  /** The fan-out shop's current members. */
  members: number;
  /** Of them, those who accepted the shop's marketing (all of them, unless a member changed it since). */
  optedIn: number;
  /**
   * Consent records of the fan-out shop (append-only: one per membership ever made, `remove` keeps them). Synthetic:
   * known only by the load shop id, never counted in consent metrics (DECISIONS 9 Dec "P3-14 fan-out seed").
   */
  consents: number;
};

export async function fanoutSeedCounts(
  database: Database | Transaction,
): Promise<FanoutSeedCounts> {
  const shopId = loadShopId(LOAD_FANOUT_SHOP_INDEX);
  const [row] = [
    ...(await database.execute<Record<keyof FanoutSeedCounts, string>>(sql`
      SELECT
        (SELECT count(*) FROM memberships WHERE shop_id = ${shopId}::uuid) AS "members",
        (SELECT count(*) FROM memberships WHERE shop_id = ${shopId}::uuid AND marketing_opt_in) AS "optedIn",
        (SELECT count(*) FROM marketing_consents WHERE shop_id = ${shopId}::uuid) AS "consents"`)),
  ];
  if (!row) throw new Error("load seed: no fan-out counts");
  return {
    members: Number(row.members),
    optedIn: Number(row.optedIn),
    consents: Number(row.consents),
  };
}

/**
 * `seed --fanout <members>`: the fan-out shop (active, the café programme), its owner, and customers 0 to members−1
 * (the launch tier's own accounts, created if missing) as its members, each opted in to its marketing with the consent
 * record a join writes (COMPLIANCE §3: wording version, hash of the exact text, the member as actor; the memberships'
 * deferred trigger checks it at commit). Idempotent (fixed ids, ON CONFLICT DO NOTHING; a membership's consent record
 * is written only when the membership is), set-based in batches of {@link LOAD_BATCH}, one transaction, one audit row
 * (counts only). No outbox job and no notification: the fan-out CLI sends the announcement through the real service.
 */
export async function runFanoutSeed(
  database: Database,
  members: number,
): Promise<FanoutSeedCounts> {
  if (!Number.isSafeInteger(members) || members < 1 || members > LOAD_FANOUT_MAX)
    throw new Error("load seed: bad fan-out size");
  const shopId = loadShopId(LOAD_FANOUT_SHOP_INDEX);
  const owner = loadId("staff", LOAD_FANOUT_OWNER_INDEX);
  const wordingHash = createHash("sha256")
    .update(marketingConsentText(LOAD_FANOUT_SHOP_NAME))
    .digest("hex");
  return database.transaction(async (tx) => {
    await tx
      .insert(shops)
      .values({
        id: shopId,
        slug: `load-shop-${String(LOAD_FANOUT_SHOP_INDEX)}`,
        shopCode: loadShopCode(LOAD_FANOUT_SHOP_INDEX),
        name: LOAD_FANOUT_SHOP_NAME,
        category: "cafe",
        status: "active",
        location: { lng: -0.12, lat: 51.5 },
      })
      .onConflictDoNothing({ target: shops.id });
    await tx
      .insert(users)
      .values({
        id: owner,
        name: "Load Fan-out Owner",
        email: loadEmail("staff", LOAD_FANOUT_OWNER_INDEX),
        emailVerified: true,
      })
      .onConflictDoNothing({ target: users.id });
    await tx
      .insert(shopStaff)
      .values({ shopId, userId: owner, role: "owner", perAwardLimit: null })
      .onConflictDoNothing();
    await tx
      .insert(loyaltyPrograms)
      .values({
        shopId,
        version: 1,
        ...TEMPLATES.cafe.rules,
        activeFrom: new Date(),
        rewardsFrom: new Date(),
        createdBy: owner,
      })
      .onConflictDoNothing();

    const g = sql`g`;
    for (let from = 0; from < members; from += LOAD_BATCH) {
      const to = Math.min(from + LOAD_BATCH, members) - 1;
      const n = to - from + 1;
      await tx.execute(sql`
        INSERT INTO users (id, name, email, email_verified)
        SELECT ${sqlLoadId("customer", g)}, 'Load Customer ' || g, 'customer-' || g || ${`@${LOAD_EMAIL_DOMAIN}`}, true
          FROM generate_series(${from}::int, ${to}::int) AS g
        ON CONFLICT (id) DO NOTHING`);
      await tx.execute(sql`
        INSERT INTO customer_profiles (user_id, full_name, member_id, is_adult_confirmed, adult_confirmed_at, age_declared_at)
        SELECT ${sqlLoadId("customer", g)}, 'Load Customer ' || g, ${sqlLoadCode(g)}, true, now(), now()
          FROM generate_series(${from}::int, ${to}::int) AS g
        ON CONFLICT (user_id) DO NOTHING`);
      // Fresh membership ids every time (as the launch tier's): consent records can't be deleted, so after `remove`
      // they stay, and a later seed must not tie a new membership to an old record.
      const membershipIds = Array.from({ length: n }, () => newId()).join(",");
      const consentIds = Array.from({ length: n }, () => newId()).join(",");
      await tx.execute(sql`
        WITH ids AS (SELECT string_to_array(${membershipIds}, ',') AS m, string_to_array(${consentIds}, ',') AS c),
        created AS (
          INSERT INTO memberships (id, user_id, shop_id, marketing_opt_in)
          SELECT (ids.m)[g - ${from}::int + 1]::uuid, ${sqlLoadId("customer", g)}, ${shopId}::uuid, true
            FROM generate_series(${from}::int, ${to}::int) AS g, ids
          ON CONFLICT (user_id, shop_id) DO NOTHING
          RETURNING id, user_id)
        INSERT INTO marketing_consents (id, membership_id, user_id, shop_id, opted_in, source, wording_version, wording_hash, actor_id)
        SELECT ((SELECT c FROM ids))[row_number() OVER ()]::uuid, c.id, c.user_id, ${shopId}::uuid, true, 'join',
               ${MARKETING_CONSENT_VERSION}, ${wordingHash}, c.user_id
          FROM created c`);
    }
    const counts = await fanoutSeedCounts(tx);
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "load_seed.run",
      entity: "load_seed",
      meta: { mode: "fanout", ...counts },
    });
    return counts;
  });
}

// ── the scan shop's load offers (P3-14 step K) ──────────────────────────────────────────────────────────────

/**
 * P3-14 step K (criterion 3; security design check 9 Dec, finding 3): opts the scan shop's load members in to its
 * offers and news as a settings change would (`setShopMarketing`): `marketing_opt_in` plus the consent record a
 * settings change writes (source `settings`, the member as actor, the current wording version and the hash of the
 * exact text). Load accounts only (`10ad5eed-0001-` ids, `@load.invalid`), current members never asked yet
 * (`marketing_opt_in` NULL: a recorded opt-out is never reversed, COMPLIANCE §3, review LOW 1), so a re-run writes
 * nothing (`marketing_consents` is append-only). Synthetic accounts: never counted in consent metrics
 * (DECISIONS 9 Dec "P3-14 K load offers"). The launch seed never asks, so its members start NULL. One transaction;
 * returns how many were opted in now.
 */
export async function optInLoadMembers(database: Database): Promise<number> {
  const shopId = loadShopId(LOAD_SCAN_SHOP_INDEX);
  return database.transaction(async (tx) => {
    const [shop] = [
      ...(await tx.execute<{ name: string }>(
        sql`SELECT name FROM shops WHERE id = ${shopId}::uuid`,
      )),
    ];
    if (!shop) return 0;
    const picked = [
      ...(await tx.execute<{ id: string; user_id: string }>(sql`
        SELECT m.id, m.user_id FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.shop_id = ${shopId}::uuid AND m.left_at IS NULL AND m.marketing_opt_in IS NULL
           AND u.id::text LIKE ${LOAD_CUSTOMER_ID_LIKE} AND u.email LIKE ${`%@${LOAD_EMAIL_DOMAIN}`}
         ORDER BY m.id FOR UPDATE OF m`)),
    ];
    if (picked.length === 0) return 0;
    const wordingHash = createHash("sha256").update(marketingConsentText(shop.name)).digest("hex");
    const memberIds = picked.map((p) => p.id).join(",");
    const consentIds = picked.map(() => newId()).join(",");
    await tx.execute(sql`
      UPDATE memberships SET marketing_opt_in = true, updated_at = now()
       WHERE id = ANY (string_to_array(${memberIds}, ',')::uuid[])`);
    await tx.execute(sql`
      INSERT INTO marketing_consents (id, membership_id, user_id, shop_id, opted_in, source, wording_version, wording_hash, actor_id)
      SELECT c.id::uuid, m.id, m.user_id, m.shop_id, true, 'settings', ${MARKETING_CONSENT_VERSION}, ${wordingHash}, m.user_id
        FROM unnest(string_to_array(${memberIds}, ',')::uuid[], string_to_array(${consentIds}, ',')) AS c(membership_id, id)
        JOIN memberships m ON m.id = c.membership_id`);
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "load_seed.run",
      entity: "load_seed",
      meta: { mode: "offers-opt-in", optedIn: picked.length },
    });
    return picked.length;
  });
}

export type LoadRemoval = {
  /** Load rows still present: all zeros when the removal worked. */
  left: LoadCounts;
  /**
   * Ledger rows of load shops kept on purpose: no role may delete a ledger row (migration 0029), so they stay,
   * orphaned (their membership and shop gone), recognisable by the load shop id. No reconciliation check reads a
   * ledger row without its membership, reward or request.
   */
  ledgerKept: number;
  /** Consent records of load shops kept on purpose: append-only (0020), like the ledger; no FK, so nothing breaks. */
  consentsKept: number;
};

/**
 * `remove`: deletes every load account (their profiles, memberships, team rows and sessions go by cascade), then
 * the load shops. A load-id account with a non-load email is not deleted and shows in `left.users`: loud, never
 * silently widened.
 */
export async function removeLoadSeed(database: Database): Promise<LoadRemoval> {
  return database.transaction(async (tx) => {
    // In batches, like the seed: each user's cascades (profiles, memberships, sessions, SET NULL references) run
    // per row, and 50,000 at once outlast the role's statement timeout.
    for (;;) {
      const gone = await tx.execute<{ id: string }>(sql`
        DELETE FROM users WHERE id IN (
          SELECT id FROM users WHERE id::text LIKE ${like} AND email LIKE ${`%@${LOAD_EMAIL_DOMAIN}`}
           LIMIT ${LOAD_BATCH})
        RETURNING id`);
      if ([...gone].length === 0) break;
    }
    // Only rows the seed made: the fixed id, slug and code patterns together.
    await tx.execute(sql`
      DELETE FROM shops WHERE id::text LIKE ${like} AND slug LIKE 'load-shop-%' AND shop_code LIKE 'ZZ%'`);
    const left = await loadCounts(tx);
    const [kept] = [
      ...(await tx.execute<{ n: string }>(
        sql`SELECT count(*) AS n FROM ledger_entries WHERE shop_id::text LIKE ${like}`,
      )),
    ];
    const ledgerKept = Number(kept?.n ?? 0);
    const [consents] = [
      ...(await tx.execute<{ n: string }>(
        sql`SELECT count(*) AS n FROM marketing_consents WHERE shop_id::text LIKE ${like}`,
      )),
    ];
    const consentsKept = Number(consents?.n ?? 0);
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "load_seed.run",
      entity: "load_seed",
      meta: { mode: "remove", ...left, ledgerKept, consentsKept },
    });
    return { left, ledgerKept, consentsKept };
  });
}
