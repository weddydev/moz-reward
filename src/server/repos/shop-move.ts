import "server-only";
import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { REVIEW_USER_IDS } from "@/server/auth/review-account";
import { SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { demoPersonIds } from "@/server/demo-ids";
import { audit } from "@/server/services/audit";
import type { Rights } from "@/server/shop-move/moved-list";
import {
  INSERT_ORDER,
  MOVE_PLAN,
  type MovedKey,
  type MoveRule,
  snake,
} from "@/server/shop-move/plan";
import type { Refusal } from "@/server/shop-move/refusals";
import { isLoadShop, isSeededShop, LOAD_EMAIL_LIKE, LOAD_ID_LIKE } from "@/server/shop-move/seeded";
import { type Row, travels } from "@/server/shop-move/transform";
import { type Executor, poolFor, readSnapshot, transaction, withScope } from "./_base";

/**
 * TEMPORARY (T-34, removed after P6-01). Staging's side of the tool that moves the UK demo shops to production
 * (fu-B-p601tool; docs/plans/fu-B-p601tool.md §2, §3, §6): all its SQL. Production's is in `shop-move-import.ts`.
 *
 * Reads run in `readSnapshot` (one REPEATABLE READ, READ ONLY transaction as moz_worker, which bypasses RLS), so every
 * query here names the shops or people it may see: an allow-list of ids, never "all but". Rows come through a cursor,
 * a few hundred at a time, as Postgres text in UTC (no microsecond is lost to a JS `Date`).
 */
const uuids = (ids: Iterable<string>): SQL => sql`${sql.param([...ids])}::uuid[]`;

/** Everyone with a membership or a team row, left and former ones too, at one of these shops. */
const peopleAt = (shops: SQL): SQL =>
  sql`(SELECT user_id FROM memberships WHERE shop_id = ANY(${shops})
       UNION SELECT user_id FROM shop_staff WHERE shop_id = ANY(${shops}))`;

/** Someone who never moves in full, whoever asks: erased, seeded, load-test, synthetic, Play review or break-glass (plan §5). */
const neverMoves = (): SQL => sql`(u.erased_at IS NOT NULL
  OR u.id = ANY(${uuids([...demoPersonIds(), SYNTHETIC_USER_ID, ...REVIEW_USER_IDS])})
  OR u.id::text LIKE ${LOAD_ID_LIKE} OR u.email LIKE ${LOAD_EMAIL_LIKE}
  OR EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = u.id AND a.break_glass))`;

/**
 * Neither a member (a former one included) nor on the team any more: only an old team row ties them to these shops, so
 * nothing on production needs their details (plan §5; H-138 asks the solicitor whether that is right).
 */
const formerTeamOnly = (shops: SQL): SQL => sql`(
  NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.shop_id = ANY(${shops}))
  AND NOT EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = u.id AND t.shop_id = ANY(${shops}) AND t.active))`;

export type SourceShop = {
  readonly id: string;
  readonly code: string;
  /** The open suspension's start (Postgres text, UTC), or null: the shop still trades. */
  readonly suspendedAt: string | null;
};
/** Who and what an export covers. */
export type MoveSet = {
  readonly shops: readonly string[];
  /** Everyone whose `users` row goes along, `excluded` included. */
  readonly people: ReadonlySet<string>;
  /** Moves as a tombstone. */
  readonly excluded: ReadonlySet<string>;
  readonly excludedMemberships: ReadonlySet<string>;
  /** The photos in use. */
  readonly uploads: ReadonlySet<string>;
};
export type SourceDatabase = {
  readonly systemId: string;
  readonly databaseOid: string;
  /** The snapshot's time (Postgres text, UTC). */
  readonly at: string;
  /** Fingerprint of the columns the move reads and writes. */
  readonly schema: string;
};

const shopRows = (m: MoveSet): SQL => sql`t.shop_id = ANY(${uuids(m.shops)})`;
const userRows = (m: MoveSet): SQL => sql`t.user_id = ANY(${uuids(m.people)})`;
const memberRows = (m: MoveSet): SQL =>
  sql`t.membership_id IN (SELECT id FROM memberships WHERE shop_id = ANY(${uuids(m.shops)}))`;
/** Drafts, and live ones not yet over (they become drafts); a private offer stays behind (plan §3). */
const movedOffer = (offer: SQL): SQL => sql`${offer}.audience::text <> 'private'
  AND (${offer}.status = 'draft' OR (${offer}.status = 'live' AND ${offer}.ends_at > now()))`;

/** Which rows of each table move: the plan's `rows`, in SQL. */
const ROWS: Readonly<Record<MovedKey, (m: MoveSet) => SQL>> = {
  users: (m) => sql`t.id = ANY(${uuids(m.people)})`,
  customerProfiles: userRows,
  ageRefusals: userRows,
  shops: (m) => sql`t.id = ANY(${uuids(m.shops)})`,
  uploads: (m) => sql`${shopRows(m)} AND t.id = ANY(${uuids(m.uploads)})`,
  shopGallery: shopRows,
  shopHours: shopRows,
  shopClosures: shopRows,
  suggestionSettings: shopRows,
  referralSettings: shopRows,
  plans: shopRows,
  planReminders: shopRows,
  applications: (m) => sql`${shopRows(m)} AND t.status = 'approved'`,
  shopStaff: shopRows,
  loyaltyPrograms: shopRows,
  offers: (m) => sql`${shopRows(m)} AND ${movedOffer(sql`t`)}`,
  memberships: shopRows,
  pointRequests: (m) => sql`${shopRows(m)} AND t.status = 'approved'`,
  receipts: shopRows,
  ledgerEntries: memberRows,
  rewards: shopRows,
  redemptionCodes: (m) =>
    sql`${shopRows(m)} AND t.status = 'confirmed' AND t.reward_id IS NOT NULL`,
  referralCodes: shopRows,
  referrals: shopRows,
  pointsExpiryWarnings: memberRows,
  notificationPreferences: (m) =>
    sql`${userRows(m)} AND NOT (t.offers AND t.rewards AND t.reminders)`,
};

/** Reads a query through a cursor. One at a time: they share the name. */
async function* streamed<T extends Record<string, unknown>>(
  q: Executor,
  query: SQL,
): AsyncGenerator<T[], void, undefined> {
  await q.execute(sql`DECLARE move_rows NO SCROLL CURSOR FOR ${query}`);
  for (;;) {
    const rows = await q.execute<T>(sql`FETCH FORWARD 500 FROM move_rows`);
    if (rows.length === 0) break;
    yield [...rows] as T[];
  }
  await q.execute(sql`CLOSE move_rows`);
}

type LiveColumn = { table: string; column: string; type: string; required: boolean };

/** The live columns of every table the move writes, checked against the plan (plan §6). */
async function readSchema(q: Executor): Promise<string> {
  const planned = new Map(
    INSERT_ORDER.map((t) => [snake(t), Object.keys(MOVE_PLAN[t].columns).map(snake)]),
  );
  const live = [
    ...(await q.execute<LiveColumn>(sql`
      SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type,
             a.attnotnull AS required
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
        AND c.relkind IN ('r', 'p') AND c.relname = ANY(${sql.param([...planned.keys()])}::text[])`)),
  ].map((c) => [c.table, c.column, c.type, c.required] as const);
  const names = new Set(live.map(([table, column]) => `${table}.${column}`));
  const wanted = new Set([...planned].flatMap(([t, columns]) => columns.map((c) => `${t}.${c}`)));
  const differ = [...names.symmetricDifference(wanted)].sort();
  if (differ.length > 0)
    throw new Error(`the database's columns differ from the move plan: ${differ.join(", ")}`);
  const lines = live.map((c) => JSON.stringify(c)).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Which database this is, and the columns the move finds there (both sides). */
export async function databaseOf(q: Executor): Promise<SourceDatabase> {
  const [row] = await q.execute<{ systemId: string; databaseOid: string; at: string }>(sql`
    SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemId",
           (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS "databaseOid",
           now()::text AS at`);
  if (!row) throw new Error("the database doesn't say who it is");
  return { ...row, schema: await readSchema(q) };
}

function sourceOf(q: Executor) {
  const list = async <T extends Record<string, unknown>>(query: SQL): Promise<T[]> =>
    [...(await q.execute<T>(query))] as T[];
  return {
    database: (): Promise<SourceDatabase> => databaseOf(q),

    /** Between two photos: a transaction that sits idle for too long is ended. */
    async keepAlive(): Promise<void> {
      await q.execute(sql`SELECT 1`);
    },

    /** The shops with these codes, and every reason a shop itself gives to stop. */
    async shops(codes: readonly string[]): Promise<{ shops: SourceShop[]; refusals: Refusal[] }> {
      type Found = Omit<SourceShop, "code"> & {
        shopCode: string;
        slug: string;
        country: string;
      } & {
        status: string;
        applications: number;
        abroad: boolean;
      };
      const found = await list<Found>(sql`
        SELECT s.id::text AS id, s.shop_code AS "shopCode", s.slug, s.country, s.status::text AS status,
          (SELECT x.suspended_at::text FROM shop_suspensions x
            WHERE x.shop_id = s.id AND x.restored_at IS NULL AND s.status = 'suspended') AS "suspendedAt",
          (SELECT count(*)::int FROM applications a
            WHERE a.shop_id = s.id AND a.status = 'approved') AS applications,
          EXISTS (SELECT 1 FROM applications a WHERE a.shop_id = s.id AND a.country <> 'GB') AS abroad
        FROM shops s WHERE s.shop_code = ANY(${sql.param([...codes])}::text[]) ORDER BY s.shop_code`);
      const refusals: Refusal[] = codes
        .filter((code) => !found.some((s) => s.shopCode === code))
        .map((id) => ({ kind: "shop-unknown", id }));
      for (const s of found) {
        const no = (kind: Refusal["kind"]) => refusals.push({ kind, id: s.shopCode });
        if (s.country !== "GB" || s.abroad) no("shop-not-uk");
        if (isSeededShop(s)) no("shop-seeded");
        if (isLoadShop(s)) no("shop-load-test");
        if (s.status === "pending") no("shop-pending");
        if (s.status === "closed") no("shop-closed");
        if (s.applications !== 1) no("shop-no-application");
      }
      const shops = found.map((s) => ({ id: s.id, code: s.shopCode, suspendedAt: s.suspendedAt }));
      return { shops, refusals };
    },

    /** Everyone of these shops and the photos in use; an `--exclude-user` who isn't one of them is refused. */
    async moveSet(
      shops: readonly string[],
      exclude: readonly string[],
    ): Promise<{ set: MoveSet; refusals: Refusal[] }> {
      const at = uuids(shops);
      const people = await list<{ id: string; never: boolean }>(sql`
        SELECT u.id::text AS id, ${neverMoves()} OR ${formerTeamOnly(at)} AS never FROM users u WHERE u.id IN ${peopleAt(at)}`);
      const all = new Set(people.map((p) => p.id));
      const asked = new Set(exclude);
      const excluded = new Set(people.flatMap((p) => (p.never || asked.has(p.id) ? [p.id] : [])));
      const memberships = await list<{ id: string }>(sql`
        SELECT id::text AS id FROM memberships
        WHERE shop_id = ANY(${at}) AND user_id = ANY(${uuids(excluded)})`);
      const uploads = await list<{ id: string }>(sql`
        SELECT DISTINCT x.id::text AS id FROM (
          SELECT unnest(ARRAY[logo_upload_id, cover_upload_id]) AS id FROM shops WHERE id = ANY(${at})
          UNION ALL SELECT upload_id FROM shop_gallery WHERE shop_id = ANY(${at})
          UNION ALL SELECT main_reward_upload_id FROM loyalty_programs WHERE shop_id = ANY(${at})
          UNION ALL SELECT o.banner_upload_id FROM offers o
            WHERE o.shop_id = ANY(${at}) AND ${movedOffer(sql`o`)}) x
        WHERE x.id IS NOT NULL`);
      return {
        set: {
          shops,
          people: all,
          excluded,
          excludedMemberships: new Set(memberships.map((m) => m.id)),
          uploads: new Set(uploads.map((u) => u.id)),
        },
        refusals: exclude.filter((id) => !all.has(id)).map((id) => ({ kind: "user-unknown", id })),
      };
    },

    /** Every reason the people, the applications, the flags or the photos give to stop (plan §6). */
    async refusals(shops: readonly SourceShop[], m: MoveSet): Promise<Refusal[]> {
      const at = uuids(m.shops);
      const full = uuids([...m.people].filter((id) => !m.excluded.has(id)));
      const found = await list<Refusal>(sql`
        SELECT 'user-blocked' AS kind, id::text AS id FROM users
          WHERE id = ANY(${full}) AND blocked_at IS NOT NULL
        UNION SELECT 'user-market-suspended', user_id::text FROM marketplace_suspensions
          WHERE user_id = ANY(${full})
        UNION SELECT 'user-data-request', user_id::text FROM data_requests
          WHERE user_id = ANY(${full}) AND status = 'pending'
        UNION SELECT 'user-complaint', user_id::text FROM data_complaints
          WHERE user_id = ANY(${full}) AND status <> 'closed'
        UNION SELECT 'user-recovery', user_id::text FROM account_recoveries
          WHERE user_id = ANY(${full}) AND status IN ('open', 'approved')
        UNION SELECT 'user-other-country', x.user_id::text FROM (
            SELECT user_id, shop_id FROM memberships UNION ALL SELECT user_id, shop_id FROM shop_staff
          ) x JOIN shops s ON s.id = x.shop_id
          WHERE x.user_id = ANY(${full}) AND s.country <> 'GB'
        UNION SELECT 'shop-application-address', s.shop_code FROM shops s
          JOIN applications a ON a.shop_id = s.id AND a.status = 'approved'
          WHERE s.id = ANY(${at}) AND NOT EXISTS (
            SELECT 1 FROM users u WHERE u.id = ANY(${full}) AND lower(u.email) = a.email)
        UNION SELECT 'shop-no-owner', s.shop_code FROM shops s
          WHERE s.id = ANY(${at}) AND NOT EXISTS (
            SELECT 1 FROM shop_staff t WHERE t.shop_id = s.id AND t.role = 'owner' AND t.active
              AND t.user_id = ANY(${full}))
        UNION SELECT 'shop-picture', s.shop_code FROM uploads p JOIN shops s ON s.id = p.shop_id
          WHERE p.id = ANY(${uuids(m.uploads)}) AND p.status <> 'ready'
        ORDER BY 1, 2`);
      return [...found, ...(await this.fraud(shops, m))];
    },

    /** An open flag stops a person who moves in full, any team member, and the shop it was raised at. */
    async fraud(shops: readonly SourceShop[], m: MoveSet): Promise<Refusal[]> {
      const at = uuids(m.shops);
      const people = uuids(m.people);
      const flags = await list<{ shop: string | null; named: string[]; team: string[] }>(sql`
        SELECT coalesce(f.shop_id, f.entity_id)::text AS shop,
          array_remove(ARRAY[f.subject_user_id, f.staff_user_id, f.entity_id]::text[], NULL) AS named,
          ARRAY(SELECT t.user_id::text FROM shop_staff t WHERE t.shop_id = ANY(${at})
            AND t.user_id IN (f.subject_user_id, f.staff_user_id, f.entity_id)) AS team
        FROM fraud_flags f WHERE f.status = 'open' AND (f.shop_id = ANY(${at}) OR f.entity_id = ANY(${at})
          OR f.subject_user_id = ANY(${people}) OR f.staff_user_id = ANY(${people})
          OR f.entity_id = ANY(${people}))`);
      const out = new Map<string, Refusal>();
      const add = (r: Refusal) => out.set(`${r.kind} ${r.id}`, r);
      for (const flag of flags) {
        const here = flag.named.filter((id) => m.people.has(id));
        const stops = here.filter((id) => !m.excluded.has(id) || flag.team.includes(id));
        for (const id of stops) add({ kind: "user-fraud-flag", id });
        const code = shops.find((s) => s.id === flag.shop)?.code;
        // Only a flag that is about an excluded customer and nobody else is settled by leaving them out.
        if (code !== undefined && (stops.length > 0 || here.length === 0))
          add({ kind: "shop-fraud-flag", id: code });
      }
      return [...out.values()];
    },

    /** The moving rows of one table, with only the columns that travel or that a transform needs. */
    rows(table: MovedKey, m: MoveSet): AsyncGenerator<Row[], void, undefined> {
      const rule: MoveRule = MOVE_PLAN[table];
      const columns = Object.entries(rule.columns).flatMap(([c, cell]) =>
        travels(cell) && cell.set === undefined
          ? [sql`t.${sql.identifier(snake(c))}::text AS ${sql.identifier(c)}`]
          : [],
      );
      // Receipt numbers and programme versions start at 1 and move by 1: the importer needs them in order.
      const order =
        table === "receipts"
          ? sql` ORDER BY t.shop_id, t.number`
          : table === "loyaltyPrograms"
            ? sql` ORDER BY t.shop_id, t.version`
            : sql``;
      return streamed<Record<string, string | null>>(
        q,
        sql`SELECT ${sql.join(columns, sql`, `)} FROM ${sql.identifier(snake(table))} t WHERE ${ROWS[table](m)}${order}`,
      );
    },

    /** These people's rights and choices at these shops, as they are now (plan §8 [2]). */
    async rights(shops: readonly string[], people: readonly string[]): Promise<Rights[]> {
      const at = uuids(shops);
      const out: Rights[] = [];
      const answers = (
        value: SQL,
      ) => sql`coalesce((SELECT string_agg(m.id::text || ':' || ${value}, ','
        ORDER BY m.id) FROM memberships m WHERE m.user_id = u.id AND m.shop_id = ANY(${at})), '')`;
      const query = sql`SELECT u.id::text AS id, u.erased_at IS NOT NULL AS erased,
          u.blocked_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_blocks b WHERE b.user_id = u.id
            AND b.unblocked_at IS NULL AND b.reason = ${MOVED_BLOCK_REASON}) AS blocked,
          u.email AS email,
          jsonb_build_array(p.full_name, p.phone_hash, p.adult_confirmed_at,
            (SELECT r.refused_at FROM age_refusals r WHERE r.user_id = u.id))::text AS profile,
          coalesce((SELECT string_agg(r.id, ',' ORDER BY r.id) FROM (
            SELECT id::text AS id FROM data_requests WHERE user_id = u.id
            UNION ALL SELECT id::text FROM data_complaints WHERE user_id = u.id) r), '') AS request,
          ${answers(sql`m.muted::text`)} AS mute,
          ${answers(sql`(m.left_at IS NOT NULL)::text`)} AS "left",
          ${answers(sql`coalesce(m.marketing_opt_in::text, '-')`)} AS marketing,
          concat_ws(',', coalesce(n.offers, true), coalesce(n.rewards, true),
            coalesce(n.reminders, true)) AS categories
        FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id
          LEFT JOIN notification_preferences n ON n.user_id = u.id
        WHERE u.id = ANY(${uuids(people)}) ORDER BY u.id`;
      for await (const rows of streamed<Rights>(q, query)) out.push(...rows);
      return out;
    },
  };
}
export type MoveSource = ReturnType<typeof sourceOf>;

/** Runs `fn` on one consistent, read-only view of staging's database. */
export function readMoveSource<T>(
  scope: SystemScope,
  fn: (source: MoveSource) => Promise<T>,
): Promise<T> {
  return readSnapshot(scope, async (q) => {
    await q.execute(
      sql`SELECT set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true)`,
    );
    return fn(sourceOf(q));
  });
}

export type ExportCounts = { people: number; excluded: number; rows: number; photos: number };

/** One `shop.export` row per shop. After the read-only transaction: it can't hold a write (plan §5 "Audit"). */
export async function recordShopExport(
  scope: SystemScope,
  shops: readonly SourceShop[],
  archiveHash: string,
  counts: ExportCounts,
): Promise<void> {
  await transaction(scope, async (tx) => {
    for (const shop of shops)
      await audit(tx, {
        actor: scope,
        action: "shop.export",
        entity: "shop",
        entityId: shop.id,
        // The whole archive's counts: a person can belong to more than one of its shops.
        meta: { archiveHash, shops: shops.length, ...counts },
      });
  });
}

// ── Closing staging's sign-in ─────────────────────────────────────────────────────────────────────────────────
/** The block's reason, by which `reconcile` knows the tool's own blocks. */
export const MOVED_BLOCK_REASON = "Moved to production: this account is used there now.";

/** `other_shop`: a shop they are or were on isn't suspended and exported since. Nothing is written but for `blocked`. */
export type MovedTeamOutcome =
  "blocked" | "missing" | "erased" | "admin" | "not_team" | "other_shop" | "already";

/**
 * Closes a moved shop's owner or staff account on staging (definer `admin_block_moved_team`, C-323), with
 * `MOVED_BLOCK_REASON` as the reason. `admin_block_user` keeps refusing teams.
 */
export async function blockMovedTeam(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; userId: string },
): Promise<MovedTeamOutcome> {
  // admin-scope: the definer acts on this one account only
  const rows = await withScope(
    scope,
    (db) =>
      db.execute<{ outcome: MovedTeamOutcome }>(
        sql`SELECT public.admin_block_moved_team(${v.id}::uuid, ${v.userId}::uuid) AS outcome`,
      ),
    tx,
  );
  return rows[0]?.outcome ?? "missing";
}

/** The role of the admin a run is made for: an active owner or support admin, never the break-glass account. */
export async function readActingAdmin(scope: SystemScope, id: string): Promise<AdminRole | null> {
  const [row] = await poolFor(scope).execute<{ role: AdminRole }>(sql`
    SELECT role::text AS role FROM admin_members
    WHERE user_id = ${id}::uuid AND active AND NOT break_glass AND role IN ('owner', 'support')`);
  return row?.role ?? null;
}

/**
 * Whether someone can still sign in on staging, and who may close it. `team`: on the team, now or before, of moved shops
 * only; `other_shop`: also of one that isn't suspended and exported since, the check of `admin_block_moved_team` (0152).
 */
export type SignInState = "open" | "closed" | "team" | "other_shop" | "admin";

export async function readSignInStates(
  scope: SystemScope,
  people: readonly string[],
): Promise<Map<string, SignInState>> {
  const rows = await poolFor(scope).execute<{ id: string; state: SignInState }>(sql`
    SELECT u.id::text AS id, CASE WHEN u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL THEN 'closed'
      WHEN EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = u.id) THEN 'admin'
      WHEN EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = u.id AND NOT EXISTS (
        SELECT 1 FROM shops s
          JOIN shop_suspensions x ON x.shop_id = s.id AND x.restored_at IS NULL
          JOIN audit_logs l ON l.entity_id = s.id::text AND l.at >= x.suspended_at
        WHERE s.id = t.shop_id AND s.status = 'suspended' AND l.action = 'shop.export' AND l.entity = 'shop'
          AND l.actor_role = 'system' AND l.actor_id IS NULL)) THEN 'other_shop'
      WHEN EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = u.id) THEN 'team'
      ELSE 'open' END AS state
    FROM users u WHERE u.id = ANY(${uuids(people)}) ORDER BY u.id`);
  return new Map([...rows].map((r) => [r.id, r.state]));
}

/** Which of these people are members today of a shop that isn't one of `shops`. */
export async function readMembersElsewhere(
  scope: SystemScope,
  people: readonly string[],
  shops: readonly string[],
): Promise<Set<string>> {
  const rows = await poolFor(scope).execute<{ id: string }>(sql`
    SELECT DISTINCT user_id::text AS id FROM memberships
    WHERE user_id = ANY(${uuids(people)}) AND shop_id <> ALL(${uuids(shops)}) AND left_at IS NULL`);
  return new Set([...rows].map((r) => r.id));
}

/** Everyone on these shops' teams, former ones and those who joined after the export included. */
export async function readTeamOf(scope: SystemScope, shops: readonly string[]): Promise<string[]> {
  const rows = await poolFor(scope).execute<{ id: string }>(sql`
    SELECT DISTINCT user_id::text AS id FROM shop_staff WHERE shop_id = ANY(${uuids(shops)}) ORDER BY 1`);
  return [...rows].map((r) => r.id);
}

/** One row before the first block, one after the last. */
export async function recordSignInRun(
  scope: SystemScope,
  /** `offList`: on a moved shop's team but not on the list. `accepted`: who stays open on a human's yes, with why. */
  meta: { adminId: string; operator: string; listed: number; offList: number } & (
    | { step: "start"; open: number }
    | {
        step: "end";
        blocked: number;
        stillOpen: number;
        accepted: readonly { id: string; state: string }[];
      }
  ),
): Promise<void> {
  await transaction(scope, (tx) =>
    audit(tx, { actor: scope, action: "shop.move_sign_in_closed", entity: "system", meta }),
  );
}
