import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, type SQL, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import {
  type BirthdayMatch,
  DEFAULT_TEMPLATES,
  DEFAULT_WINBACK_DAYS,
  isWinbackThreshold,
  type SuggestionDraft,
  type SuggestionKind,
  type SuggestionMember,
  type SuggestionStatus,
  type WinbackThreshold,
} from "@/lib/suggestions";
import { LONDON_TZ } from "@/lib/time";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";
import type { ShopReadScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberships, shops, suggestions, suggestionSettings } from "@/server/db/schema";
import { inShop, transaction, withScope } from "./_base";
import { memberAcceptsMarketing } from "./marketing";
import { memberCards } from "./point-requests";

/**
 * P3-10 Suggestions (migration 0098; rules `src/lib/suggestions.ts`). The jobs (moz_worker) draft and close
 * suggestions; the consent rule is part of each INSERT … SELECT (as every marketing pick, `repos/marketing.ts`). The
 * shop's team reads its own; the owner decides one under its row lock.
 */

// ── the jobs ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Shops a run visits, by id: every shop whose stored state could still create offers (a renewed restricted shop is
 * active at once, so the caller reads the effective state). `last` is null when the page wasn't full.
 */
export async function suggestionShopsPage(
  scope: SystemScope,
  page: { after: string | null; limit: number; shopId?: string },
): Promise<{ ids: string[]; last: string | null }> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: shops.id })
      .from(shops)
      .where(
        and(
          notInArray(shops.status, ["pending", "suspended", "closed"]),
          sql`${shops.id} <> ${REVIEW_SHOP_ID}::uuid`,
          page.after ? sql`${shops.id} > ${page.after}::uuid` : undefined,
          page.shopId ? sql`${shops.id} = ${page.shopId}::uuid` : undefined,
        ),
      )
      .orderBy(asc(shops.id))
      .limit(page.limit),
  );
  const ids = rows.map((r) => r.id as string);
  return { ids, last: ids.length === page.limit ? (ids.at(-1) ?? null) : null };
}

export type ShopSuggestionSettings = {
  winbackDays: WinbackThreshold;
  templates: Record<SuggestionKind, SuggestionDraft | null>;
};

type SettingsRow = typeof suggestionSettings.$inferSelect;

const toSettings = (row: SettingsRow | undefined): ShopSuggestionSettings => {
  const saved = (
    title: string | null,
    description: string | null,
    terms: string | null,
    validDays: number | null,
  ): SuggestionDraft | null =>
    title !== null && description !== null && validDays !== null
      ? { title, description, terms, validDays }
      : null;
  const days = row?.winbackDays ?? DEFAULT_WINBACK_DAYS;
  return {
    winbackDays: isWinbackThreshold(days) ? days : DEFAULT_WINBACK_DAYS,
    templates: {
      birthday: row
        ? saved(
            row.birthdayTitle,
            row.birthdayDescription,
            row.birthdayTerms,
            row.birthdayValidDays,
          )
        : null,
      winback: row
        ? saved(row.winbackTitle, row.winbackDescription, row.winbackTerms, row.winbackValidDays)
        : null,
    },
  };
};

/** A shop's settings (the defaults when the owner never saved any). */
export async function readSuggestionSettings(
  scope: ShopReadScope | SystemScope,
  shopId: string,
  tx?: Transaction,
): Promise<ShopSuggestionSettings> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.select().from(suggestionSettings).where(eq(suggestionSettings.shopId, shopId)).limit(1),
    tx,
  );
  return toSettings(row);
}

/**
 * Closes a shop's open suggestions that can't be sent any more: birthdays past their day (`expired`), and win-backs
 * whose member has visited since, or left (`withdrawn`). Returns how many of each.
 */
export async function closeStaleSuggestions(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
  now: Date,
): Promise<{ expired: number; withdrawn: number }> {
  const at = sql`${now.toISOString()}::timestamptz`;
  return withScope(
    scope,
    async (q) => {
      const expired = await q.execute(sql`
        UPDATE suggestions s SET status = 'expired', decided_at = ${at}
         WHERE s.shop_id = ${shopId}::uuid AND s.status = 'open' AND s.expires_at <= ${at}
        RETURNING s.id`);
      const withdrawn = await q.execute(sql`
        UPDATE suggestions s SET status = 'withdrawn', decided_at = ${at}
          FROM memberships m
         WHERE s.shop_id = ${shopId}::uuid AND s.status = 'open' AND m.id = s.membership_id
           AND (m.left_at IS NOT NULL
                OR (s.kind = 'winback'
                    AND (coalesce(m.last_visit_at, m.joined_at) AT TIME ZONE ${LONDON_TZ})::date > s.cycle))
        RETURNING s.id`);
      return { expired: [...expired].length, withdrawn: [...withdrawn].length };
    },
    tx,
  );
}

/** The draft columns of a new suggestion: the shop's saved template, else the default (`draftFor`). */
const draftColumns = (kind: SuggestionKind) => {
  const d = DEFAULT_TEMPLATES[kind];
  const col = (name: string) => sql.raw(`ss.${kind}_${name}`);
  // The four template columns are set together (CHECK), so one test picks the whole template.
  const saved = sql`ss.${sql.raw(`${kind}_title`)} IS NOT NULL`;
  return sql`
    CASE WHEN ${saved} THEN ${col("title")} ELSE ${d.title} END,
    CASE WHEN ${saved} THEN ${col("description")} ELSE ${d.description} END,
    CASE WHEN ${saved} THEN ${col("terms")} ELSE ${d.terms}::text END,
    CASE WHEN ${saved} THEN ${col("valid_days")} ELSE ${d.validDays}::smallint END`;
};

const INSERT_COLUMNS = sql`(id, shop_id, membership_id, kind, cycle, title, description, terms, valid_days,
  expires_at, created_at, updated_at)`;

/**
 * Drafts the next page (by membership id) of birthday suggestions: members of the shop who accept its marketing and
 * whose birthday falls on one of `matches`. One per member and cycle (a re-run inserts nothing).
 */
export type BirthdayPage = {
  shopId: string;
  matches: readonly (BirthdayMatch & { expiresAt: Date })[];
  after: string | null;
  limit: number;
  now: Date;
};

export async function insertBirthdaySuggestions(
  scope: SystemScope,
  tx: Transaction,
  input: BirthdayPage,
): Promise<{ inserted: number; last: string | null }> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ id: string; inserted: boolean }>(birthdayInsertSql(input)),
    tx,
  );
  return pageResult([...rows], input.limit);
}

const pageResult = (
  all: readonly { id: string; inserted: boolean }[],
  limit: number,
): { inserted: number; last: string | null } => ({
  inserted: all.filter((r) => r.inserted).length,
  last: all.length === limit ? (all.at(-1)?.id ?? null) : null,
});

/**
 * The birthday run's statement for one page (exported so the E2E test API runs the job's own SQL as `moz_worker`:
 * the web process has no worker pool, P0-20).
 */
export function birthdayInsertSql(input: BirthdayPage): SQL {
  const { shopId, matches, after, limit, now } = input;
  const at = sql`${now.toISOString()}::timestamptz`;
  const ids = Array.from({ length: limit }, () => newId());
  return sql`
        WITH bd AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(
            matches.map((x) => ({
              day: x.day,
              month: x.month,
              cycle: x.cycle,
              expires_at: x.expiresAt.toISOString(),
            })),
          )}::jsonb) AS b(day int, month int, cycle date, expires_at timestamptz)
        ), cand AS MATERIALIZED (
          SELECT m.id, b.cycle, b.expires_at, row_number() OVER (ORDER BY m.id) AS rn
            FROM memberships m
            JOIN customer_profiles p ON p.user_id = m.user_id
            JOIN bd b ON b.day = p.birthday_day AND b.month = p.birthday_month
           WHERE m.shop_id = ${shopId}::uuid
             AND (${after}::uuid IS NULL OR m.id > ${after}::uuid)
             AND ${memberAcceptsMarketing(false, "rewards")}
           ORDER BY m.id LIMIT ${limit}
        ), ins AS (
          INSERT INTO suggestions ${INSERT_COLUMNS}
          SELECT i.id, ${shopId}::uuid, c.id, 'birthday', c.cycle, ${draftColumns("birthday")},
                 c.expires_at, ${at}, ${at}
            FROM cand c
            JOIN unnest(${sql.param(ids)}::uuid[]) WITH ORDINALITY AS i(id, rn) ON i.rn = c.rn
            LEFT JOIN suggestion_settings ss ON ss.shop_id = ${shopId}::uuid
          ON CONFLICT (shop_id, membership_id, kind, cycle) DO NOTHING
          RETURNING membership_id
        )
        SELECT c.id, EXISTS (SELECT 1 FROM ins WHERE ins.membership_id = c.id) AS inserted
          FROM cand c ORDER BY c.id`;
}

/**
 * Drafts the next page of win-back suggestions: members who accept the shop's marketing, whose last visit (or join)
 * was before `dueBefore`, with no open win-back and none sent or skipped since `repeatFrom`. The cycle is the visit's
 * London date, so a re-run inserts nothing.
 */
export type WinbackPage = {
  shopId: string;
  dueBefore: Date;
  repeatFrom: Date;
  after: string | null;
  limit: number;
  now: Date;
};

export async function insertWinbackSuggestions(
  scope: SystemScope,
  tx: Transaction,
  input: WinbackPage,
): Promise<{ inserted: number; last: string | null }> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ id: string; inserted: boolean }>(winbackInsertSql(input)),
    tx,
  );
  return pageResult([...rows], input.limit);
}

/** The win-back run's statement for one page (exported for the E2E test API, as `birthdayInsertSql`). */
export function winbackInsertSql(input: WinbackPage): SQL {
  const { shopId, after, limit, now } = input;
  const at = sql`${now.toISOString()}::timestamptz`;
  const ids = Array.from({ length: limit }, () => newId());
  return sql`
        WITH cand AS MATERIALIZED (
          SELECT m.id, (coalesce(m.last_visit_at, m.joined_at) AT TIME ZONE ${LONDON_TZ})::date AS cycle,
                 row_number() OVER (ORDER BY m.id) AS rn
            FROM memberships m
           WHERE m.shop_id = ${shopId}::uuid
             AND (${after}::uuid IS NULL OR m.id > ${after}::uuid)
             AND coalesce(m.last_visit_at, m.joined_at) < ${input.dueBefore.toISOString()}::timestamptz
             AND ${memberAcceptsMarketing(false, "rewards")}
             AND NOT EXISTS (
               SELECT 1 FROM suggestions s
                WHERE s.membership_id = m.id AND s.kind = 'winback'
                  AND (s.status = 'open'
                       OR (s.status IN ('sent', 'skipped')
                           AND s.decided_at >= ${input.repeatFrom.toISOString()}::timestamptz)))
           ORDER BY m.id LIMIT ${limit}
        ), ins AS (
          INSERT INTO suggestions ${INSERT_COLUMNS}
          SELECT i.id, ${shopId}::uuid, c.id, 'winback', c.cycle, ${draftColumns("winback")}, NULL, ${at}, ${at}
            FROM cand c
            JOIN unnest(${sql.param(ids)}::uuid[]) WITH ORDINALITY AS i(id, rn) ON i.rn = c.rn
            LEFT JOIN suggestion_settings ss ON ss.shop_id = ${shopId}::uuid
          ON CONFLICT (shop_id, membership_id, kind, cycle) DO NOTHING
          RETURNING membership_id
        )
        SELECT c.id, EXISTS (SELECT 1 FROM ins WHERE ins.membership_id = c.id) AS inserted
          FROM cand c ORDER BY c.id`;
}

// ── the shop ──────────────────────────────────────────────────────────────────────────────────────────────

export type SuggestionRow = {
  id: string;
  membershipId: string;
  kind: SuggestionKind;
  cycle: string;
  status: SuggestionStatus;
  draft: SuggestionDraft;
  expiresAt: Date | null;
  offerId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
};

const rowColumns = {
  id: suggestions.id,
  membershipId: suggestions.membershipId,
  kind: suggestions.kind,
  cycle: suggestions.cycle,
  status: suggestions.status,
  title: suggestions.title,
  description: suggestions.description,
  terms: suggestions.terms,
  validDays: suggestions.validDays,
  expiresAt: suggestions.expiresAt,
  offerId: suggestions.offerId,
  createdAt: suggestions.createdAt,
  decidedAt: suggestions.decidedAt,
};

type Selected = {
  [K in keyof typeof rowColumns]: (typeof rowColumns)[K]["_"]["data"] | null;
};

const toRow = (r: Selected): SuggestionRow => ({
  id: r.id as string,
  membershipId: r.membershipId as string,
  kind: r.kind as SuggestionKind,
  cycle: r.cycle as string,
  status: r.status as SuggestionStatus,
  draft: {
    title: r.title as string,
    description: r.description as string,
    terms: r.terms,
    validDays: r.validDays as number,
  },
  expiresAt: r.expiresAt,
  offerId: r.offerId,
  createdAt: r.createdAt as Date,
  decidedAt: r.decidedAt,
});

/** The shop's suggestions with these statuses, newest first (the inbox reads `open`). */
export async function listShopSuggestions(
  scope: ShopReadScope,
  filter: { statuses: readonly SuggestionStatus[]; limit: number },
  tx?: Transaction,
): Promise<SuggestionRow[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select(rowColumns)
        .from(suggestions)
        .where(inShop(suggestions.shopId, scope, inArray(suggestions.status, [...filter.statuses])))
        .orderBy(desc(suggestions.createdAt), desc(suggestions.id))
        .limit(filter.limit),
    tx,
  );
  return rows.map(toRow);
}

/** A row of the Suggestions page: the suggestion and the member it names (name and member ID, as on Requests). */
export type InboxSuggestion = SuggestionRow & {
  member: { name: string; memberId: string } | null;
  lastVisitAt: Date | null;
  joinedAt: Date;
};

/** At most this many rows per list (`memberCards` reads ≤ 100 members at once). */
export const INBOX_ROWS_MAX = 100;

/**
 * The Suggestions page's rows (P3-10 step B): the open drafts (oldest first: a birthday's draft is made 7 days ahead,
 * so the first is the soonest), or the decided ones, the latest decision first. The team reads them (0098).
 */
export async function listInboxSuggestions(
  scope: ShopReadScope,
  filter: { decided: boolean; limit: number },
): Promise<InboxSuggestion[]> {
  const limit = Math.min(Math.max(1, Math.trunc(filter.limit)), INBOX_ROWS_MAX);
  return transaction(scope, async (tx) => {
    const rows = await tx
      .select({
        ...rowColumns,
        userId: memberships.userId,
        lastVisitAt: memberships.lastVisitAt,
        joinedAt: memberships.joinedAt,
      })
      .from(suggestions)
      .innerJoin(memberships, eq(memberships.id, suggestions.membershipId))
      .where(
        inShop(
          suggestions.shopId,
          scope,
          filter.decided ? ne(suggestions.status, "open") : eq(suggestions.status, "open"),
        ),
      )
      .orderBy(
        ...(filter.decided
          ? [desc(suggestions.decidedAt), desc(suggestions.id)]
          : [asc(suggestions.createdAt), asc(suggestions.id)]),
      )
      .limit(limit);
    const cards = await memberCards(scope, tx, [...new Set(rows.map((r) => r.userId))]);
    return rows.map(({ userId, lastVisitAt, joinedAt, ...r }) => ({
      ...toRow(r),
      member: cards.get(userId) ?? null,
      lastVisitAt,
      joinedAt,
    }));
  });
}

/** How many drafts wait, per kind (Overview's preview). */
export async function countOpenSuggestions(
  scope: ShopReadScope,
): Promise<Record<SuggestionKind, number>> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ kind: suggestions.kind, count: sql<number>`count(*)::int` })
      .from(suggestions)
      .where(inShop(suggestions.shopId, scope, eq(suggestions.status, "open")))
      .groupBy(suggestions.kind),
  );
  const out: Record<SuggestionKind, number> = { birthday: 0, winback: 0 };
  for (const r of rows) out[r.kind] = r.count;
  return out;
}

/** The scoped shop's suggestion, locked for the owner's decision; null when it isn't theirs to decide. */
export async function lockShopSuggestion(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<SuggestionRow | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(rowColumns)
        .from(suggestions)
        .where(inShop(suggestions.shopId, scope, eq(suggestions.id, id)))
        .limit(1)
        .for("update"),
    tx,
  );
  return row ? toRow(row) : null;
}

/** The member a suggestion names, as the send-time check reads them (the team reads its members). */
export async function readSuggestionMember(
  scope: ShopScope,
  membershipId: string,
  tx: Transaction,
): Promise<SuggestionMember | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          leftAt: memberships.leftAt,
          marketingOptIn: memberships.marketingOptIn,
          muted: memberships.muted,
          lastVisitAt: memberships.lastVisitAt,
          joinedAt: memberships.joinedAt,
        })
        .from(memberships)
        .where(inShop(memberships.shopId, scope, eq(memberships.id, membershipId)))
        .limit(1),
    tx,
  );
  // An erased member's suggestions are deleted with the erasure (0098), so an open one names a person.
  return row ? { ...row, erased: false } : null;
}

/** Records the owner's decision on an open suggestion (stamped with the database's now, as the guard requires). */
export async function decideShopSuggestion(
  scope: ShopScope,
  id: string,
  decision:
    | { status: "sent"; offerId: string; draft: SuggestionDraft }
    | { status: Exclude<SuggestionStatus, "open" | "sent"> },
  tx: Transaction,
): Promise<void> {
  const set =
    decision.status === "sent"
      ? {
          status: decision.status,
          offerId: decision.offerId,
          title: decision.draft.title,
          description: decision.draft.description,
          terms: decision.draft.terms,
          validDays: decision.draft.validDays,
        }
      : { status: decision.status };
  await withScope(
    scope,
    (q) =>
      q
        .update(suggestions)
        .set({ ...set, decidedAt: sql`now()` })
        .where(
          inShop(suggestions.shopId, scope, eq(suggestions.id, id), isNull(suggestions.decidedAt)),
        ),
    tx,
  );
}

/** The owner's settings: the threshold and, per kind, a saved template or null (back to the default). */
export async function saveSuggestionSettings(
  scope: ShopScope,
  values: {
    winbackDays: WinbackThreshold;
    templates: Record<SuggestionKind, SuggestionDraft | null>;
  },
  tx: Transaction,
): Promise<void> {
  const t = (d: SuggestionDraft | null) => ({
    title: d?.title ?? null,
    description: d?.description ?? null,
    terms: d ? d.terms : null,
    validDays: d?.validDays ?? null,
  });
  const b = t(values.templates.birthday);
  const w = t(values.templates.winback);
  const row = {
    winbackDays: values.winbackDays,
    birthdayTitle: b.title,
    birthdayDescription: b.description,
    birthdayTerms: b.terms,
    birthdayValidDays: b.validDays,
    winbackTitle: w.title,
    winbackDescription: w.description,
    winbackTerms: w.terms,
    winbackValidDays: w.validDays,
  };
  await withScope(
    scope,
    (q) =>
      q
        .insert(suggestionSettings)
        .values({ shopId: scope.shopId, ...row })
        .onConflictDoUpdate({ target: suggestionSettings.shopId, set: row }),
    tx,
  );
}
