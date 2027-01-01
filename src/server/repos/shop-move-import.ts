import "server-only";
import { randomBytes } from "node:crypto";
import { getTableColumns, type SQL, sql } from "drizzle-orm";
import { REVIEW_USER_IDS } from "@/server/auth/review-account";
import { SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import type { SystemScope } from "@/server/authz/scope";
import * as schema from "@/server/db/schema";
import { demoPersonIds } from "@/server/demo-ids";
import { audit } from "@/server/services/audit";
import { type Cell, type FreshKey, MOVE_PLAN, type MovedKey, snake } from "@/server/shop-move/plan";
import { ImportRefused, type Refusal, type RefusalKind } from "@/server/shop-move/refusals";
import type { Row } from "@/server/shop-move/transform";
import { type Executor, transaction } from "./_base";
import { type Within } from "./integrity";
import { databaseOf, type SourceDatabase } from "./shop-move";

/**
 * TEMPORARY (T-34, removed after P6-01). Production's side of the shop move (fu-B-p601tool; docs/plans/
 * fu-B-p601tool.md §2, §4, §6): one transaction of moz_worker that becomes moz_shop_import, the role the host script
 * creates right before and drops right after (infra/postgres/shop-import-role.sql). It holds INSERT on the plan's
 * tables and UPDATE on seven columns, nothing else, so no statement here can change a row production already has.
 *
 * Every value goes in as one JSON parameter that Postgres turns into rows of the table's own types; table and column
 * names come from the plan, never from the archive.
 */
const IMPORT_ROLE = "moz_shop_import";
const uuids = (ids: Iterable<string>): SQL => sql`${sql.param([...ids])}::uuid[]`;
const texts = (values: Iterable<string>): SQL => sql`${sql.param([...values])}::text[]`;

/** The plan's SQL cells. Written out here: the plan's text is compared, never run. */
const EXPRESSIONS: Readonly<Record<string, SQL>> = {
  "txid_current()": sql`txid_current()`,
  "now() + interval '7 days'": sql`now() + interval '7 days'`,
};
const expressionsOf = (table: MovedKey | FreshKey): [string, SQL][] =>
  Object.entries<Cell>(MOVE_PLAN[table].columns).flatMap(([column, cell]) => {
    if (cell.sql === undefined) return [];
    const expression = EXPRESSIONS[cell.sql];
    if (!expression) throw new Error(`${table}.${column}: an SQL cell the importer doesn't know`);
    return [[column, expression]];
  });

/** The rows as one JSON text. A jsonb value is put in as the text it is: it was parsed once and isn't re-spelled. */
function recordset(table: MovedKey | FreshKey, columns: readonly string[], rows: readonly Row[]) {
  const live = getTableColumns(schema[table]) as Record<string, { getSQLType: () => string }>;
  const cells = columns.map((c) => ({
    column: c,
    name: JSON.stringify(snake(c)),
    raw: live[c]?.getSQLType() === "jsonb",
  }));
  const line = (row: Row): string =>
    cells
      .map(({ column, name, raw }) => {
        const value = row[column] ?? null;
        return `${name}:${raw && value !== null ? value : JSON.stringify(value)}`;
      })
      .join(",");
  return sql`jsonb_populate_recordset(NULL::${sql.identifier(snake(table))}, ${`[${rows
    .map((r) => `{${line(r)}}`)
    .join(",")}]`}::text::jsonb)`;
}

export type OwnerInvite = { readonly shopId: string; readonly email: string };
export type HereAlready = {
  readonly id: string;
  readonly email: string;
  readonly erased: boolean;
  readonly profile: boolean;
  readonly ageRefusal: boolean;
  readonly preferences: boolean;
};

function targetOf(q: Executor) {
  const list = async <T extends Record<string, unknown>>(query: SQL): Promise<T[]> =>
    [...(await q.execute<T>(query))] as T[];
  /** Ids of the archive's rows whose value belongs to a row with another id here. */
  const taken = (rows: SQL, kind: RefusalKind) =>
    list<{ id: string }>(rows).then((found) => found.map(({ id }): Refusal => ({ kind, id })));
  return {
    /** Which of these shops are here, and whether an import brought them. */
    shopsHere: (ids: readonly string[]) =>
      list<{ id: string; code: string; imported: boolean }>(sql`
        SELECT s.id::text AS id, s.shop_code AS code, EXISTS (SELECT 1 FROM audit_logs a
          WHERE a.action = 'shop.import' AND a.entity = 'shop' AND a.entity_id = s.id::text) AS imported
        FROM shops s WHERE s.id = ANY(${uuids(ids)}) ORDER BY s.shop_code`),

    /** The people of these ids who are here already, and what production holds of them. */
    async peopleHere(ids: readonly string[]): Promise<Map<string, HereAlready>> {
      const found = await list<HereAlready>(sql`
        SELECT u.id::text AS id, u.email, u.erased_at IS NOT NULL AS erased,
          EXISTS (SELECT 1 FROM customer_profiles p WHERE p.user_id = u.id) AS profile,
          EXISTS (SELECT 1 FROM age_refusals r WHERE r.user_id = u.id) AS "ageRefusal",
          EXISTS (SELECT 1 FROM notification_preferences n WHERE n.user_id = u.id) AS preferences
        FROM users u WHERE u.id = ANY(${uuids(ids)})`);
      return new Map(found.map((p) => [p.id, p]));
    },

    /** What these rows would take from someone else here (plan §6). Looked up first: a failed key names the row. */
    async conflicts(table: MovedKey, rows: readonly Row[]): Promise<Refusal[]> {
      const of = (column: string) => rows.map((r) => r[column] ?? "");
      const pairs = (id: string, value: string) =>
        sql`unnest(${uuids(of(id))}, ${texts(of(value))}) AS x(id, value)`;
      if (table === "users")
        return taken(
          sql`SELECT x.id::text AS id FROM ${pairs("id", "email")} JOIN users u
            ON lower(u.email) = lower(x.value) AND u.id <> x.id ORDER BY 1`,
          "user-email-taken",
        );
      if (table === "customerProfiles")
        return taken(
          sql`SELECT x.id::text AS id FROM ${pairs("userId", "memberId")} JOIN customer_profiles p
            ON p.member_id = x.value AND p.user_id <> x.id ORDER BY 1`,
          "user-member-id-taken",
        );
      if (table === "referralCodes")
        return taken(
          sql`SELECT m.user_id::text AS id FROM ${pairs("membershipId", "code")}
            JOIN referral_codes c ON c.code = x.value AND c.membership_id <> x.id
            JOIN memberships m ON m.id = x.id ORDER BY 1`,
          "user-referral-code-taken",
        );
      if (table !== "shops") return [];
      const codeOf = new Map(rows.map((r) => [r["id"], r["shopCode"] ?? ""]));
      const found = [
        ...(await taken(
          sql`SELECT x.id::text AS id FROM ${pairs("id", "shopCode")} JOIN shops s
            ON s.shop_code = x.value AND s.id <> x.id ORDER BY 1`,
          "shop-code-taken",
        )),
        ...(await taken(
          sql`SELECT x.id::text AS id FROM ${pairs("id", "slug")} JOIN shops s
            ON s.slug = x.value AND s.id <> x.id ORDER BY 1`,
          "shop-slug-taken",
        )),
      ];
      return found.map((r) => ({ ...r, id: codeOf.get(r.id) ?? r.id }));
    },

    async insert(table: MovedKey | FreshKey, rows: readonly Row[]): Promise<void> {
      const [first] = rows;
      if (!first) return;
      const columns = Object.keys(first);
      const own = expressionsOf(table);
      const names = [...columns, ...own.map(([c]) => c)].map((c) => sql.identifier(snake(c)));
      const values = [
        ...columns.map((c) => sql`r.${sql.identifier(snake(c))}`),
        ...own.map(([, expression]) => expression),
      ];
      const done = await q.execute(sql`
        INSERT INTO ${sql.identifier(snake(table))} (${sql.join(names, sql`, `)})
        SELECT ${sql.join(values, sql`, `)} FROM ${recordset(table, columns, rows)} r RETURNING 1`);
      if (done.length !== rows.length)
        throw new ImportRefused(`${table}: not every row was written`);
    },

    /** The plan's `update` cells of rows inserted before. */
    async update(table: "shops" | "rewards", rows: readonly Row[]): Promise<void> {
      const [first] = rows;
      if (!first) return;
      const columns = Object.keys(first).filter((c) => c !== "id");
      const sets = columns.map((c) => {
        const name = sql.identifier(snake(c));
        return sql`${name} = r.${name}`;
      });
      const done = await q.execute(sql`
        UPDATE ${sql.identifier(snake(table))} t SET ${sql.join(sets, sql`, `)}
        FROM ${recordset(table, ["id", ...columns], rows)} r WHERE t.id = r.id RETURNING 1`);
      if (done.length !== rows.length)
        throw new ImportRefused(`${table}: not every row was updated`);
    },

    /** From 1 to the shop's last receipt, one at a time: the guard takes no other way (0029). */
    async countReceipts(shopId: string, last: number): Promise<void> {
      await this.insert("shopReceiptCounters", [{ shopId, lastNumber: "1" }]);
      for (let n = 1; n < last; n++)
        await q.execute(sql`UPDATE shop_receipt_counters SET last_number = last_number + 1
          WHERE shop_id = ${shopId}::uuid`);
    },

    /** Between two photos: a transaction that sits idle for too long is ended. */
    async keepAlive(): Promise<void> {
      await q.execute(sql`SELECT 1`);
    },

    /** Everything Postgres checks only at COMMIT, now: a dry run finds it too. */
    async checkNow(): Promise<void> {
      await q.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
    },
  };
}
export type MoveTarget = ReturnType<typeof targetOf> & {
  readonly database: SourceDatabase;
  /** For the integrity checks, which read this transaction's rows. */
  readonly within: (shopIds: readonly string[]) => Within;
  readonly record: (shopId: string, meta: Record<string, string | number>) => Promise<void>;
};

/** Random bytes nobody has seen, in the form of a token's hash. */
export const unusableToken = (): string => randomBytes(32).toString("base64url");

/** Accounts that no import may bring, unless they are left out: seeded, synthetic, Play review (plan §1). */
export const fixedPeople = (): ReadonlySet<string> =>
  new Set([...demoPersonIds(), SYNTHETIC_USER_ID, ...REVIEW_USER_IDS]);

const aloneLock = sql`pg_try_advisory_xact_lock(hashtextextended('shop_move:import', 0))`;

export type NoImport = {
  /** Those of the shops that are here (by code), or whose folder an upload names (by id). */
  readonly inUse: (shopIds: readonly string[]) => Promise<string[]>;
  readonly keepAlive: () => Promise<void>;
};
/** Runs `fn` as moz_worker while no import runs or can start. For `clean-files`, which needs no other rights. */
export function whileNoImport<T>(
  scope: SystemScope,
  fn: (here: NoImport) => Promise<T>,
): Promise<T> {
  return transaction(scope, async (tx) => {
    const [start] = await tx.execute<{ alone: boolean }>(sql`SELECT ${aloneLock} AS alone`);
    if (start?.alone !== true) throw new ImportRefused("an import is running");
    return fn({
      async inUse(shopIds) {
        const found = await tx.execute<{ name: string }>(sql`
          SELECT s.shop_code AS name FROM shops s WHERE s.id = ANY(${uuids(shopIds)})
          UNION SELECT x.id FROM unnest(${texts(shopIds)}) AS x(id)
            WHERE EXISTS (SELECT 1 FROM uploads u WHERE u.shop_id::text <> x.id
              AND position('public/shops/' || x.id || '/' IN u.variants::text) > 0) ORDER BY 1`);
        return [...found].map((r) => r.name);
      },
      async keepAlive() {
        await tx.execute(sql`SELECT 1`);
      },
    });
  });
}

/** Runs `fn` as moz_shop_import in one transaction: it commits when `fn` returns and leaves nothing when it throws. */
export function writeMoveTarget<T>(
  scope: SystemScope,
  fn: (target: MoveTarget) => Promise<T>,
): Promise<T> {
  return transaction(scope, async (tx) => {
    const [start] = await tx.execute<{ alone: boolean; role: boolean }>(sql`
      SELECT set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true),
        ${aloneLock} AS alone,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${IMPORT_ROLE}) AS role`);
    if (start?.alone !== true) throw new ImportRefused("another import is running");
    if (!start.role)
      throw new ImportRefused(
        `the role ${IMPORT_ROLE} isn't there: run this through the host script`,
      );
    // As moz_worker: moz_shop_import can't read who the cluster is.
    const database = await databaseOf(tx);
    await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(IMPORT_ROLE)}`);
    // Keeps a failed row's values out of Postgres's log (review point 5).
    await tx.execute(sql`SELECT set_config('log_error_verbosity', 'terse', true)`);
    return fn({
      ...targetOf(tx),
      database,
      within: (shopIds) => ({ tx, shopIds }),
      record: (entityId, meta) =>
        audit(tx, { actor: scope, action: "shop.import", entity: "shop", entityId, meta }),
    });
  });
}
