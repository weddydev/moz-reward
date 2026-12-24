import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type {
  AdminScope,
  AuthScope,
  CustomerScope,
  Scope,
  ShopReadScope,
  SystemScope,
} from "@/server/authz/scope";
import { type Database, dbAs, type DbRole, type Transaction } from "@/server/db/client";
// Cycle is safe: services/audit uses withScope only inside a function body.
import { env } from "@/server/env";
import { audit } from "@/server/services/audit";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * Repository base (P0-03, P0-20, SECURITY §3). Repositories are the only modules that may import the DB client
 * (ESLint `no-restricted-imports`), and they reach it only through these helpers, which all take a scope.
 * Two walls:
 *  1. App filter: tenant conditions are built from the scope (`inShop`, `ownedBy`), never from caller ids.
 *  2. Row-Level Security: every tenant/public query runs in a transaction that first does
 *     `SET LOCAL app.scope / app.user_id / app.shop_id` (set_config(..., true)), as `moz_app` (no BYPASSRLS).
 *     SET LOCAL ends with the transaction, so a pooled connection never carries another request's tenant, and a
 *     transaction-mode pooler can be added with no code change.
 * The scope picks the database role: tenant/public → `moz_app`, auth → `moz_auth`, system → `moz_worker`.
 * The raw pool of the RLS role is never handed out, so there is no `.transaction()` that skips the settings.
 */
export type Executor = Database | Transaction;

const roleFor = (scope: Scope): DbRole =>
  scope.kind === "auth" ? "auth" : scope.kind === "system" ? "system" : "app";

/** Whether queries for this scope depend on the RLS settings (moz_app). */
const needsSettings = (scope: Scope): boolean => roleFor(scope) === "app";

/**
 * The values `SET LOCAL` gives the policies for a scope (drizzle/0009_rls.sql). View-as (0060) leaves
 * `app.shop_id` empty on purpose: every write guard and team policy compares against `app_shop_id()`, so none
 * matches; its reads go through `app_viewas_shop_id()`, which looks the shop up from `app.view_session_id`.
 */
export function rlsSettings(scope: Scope): {
  scope: string;
  userId: string;
  shopId: string;
  viewSessionId: string;
} {
  switch (scope.kind) {
    case "customer":
    case "admin":
      return { scope: scope.kind, userId: scope.userId, shopId: "", viewSessionId: "" };
    case "shop":
      return { scope: "shop", userId: scope.userId, shopId: scope.shopId, viewSessionId: "" };
    case "viewas":
      return {
        scope: "viewas",
        userId: scope.userId,
        shopId: "",
        viewSessionId: scope.viewSessionId,
      };
    case "public":
    case "auth":
    case "system":
      return { scope: scope.kind, userId: "", shopId: "", viewSessionId: "" };
  }
}

async function applySettings(tx: Transaction, scope: Scope): Promise<void> {
  const s = rlsSettings(scope);
  await tx.execute(
    sql`SELECT set_config('app.scope', ${s.scope}, true), set_config('app.user_id', ${s.userId}, true), set_config('app.shop_id', ${s.shopId}, true), set_config('app.view_session_id', ${s.viewSessionId}, true)`,
  );
}

/**
 * View-as transactions are READ ONLY [8]: the database refuses any write (SQLSTATE 25006) on top of RLS and the
 * compiler (write repositories take `ShopScope`), so a write reached during render fails instead of landing.
 */
const txConfig = (scope: Scope): { accessMode: "read only" } | undefined =>
  scope.kind === "viewas" ? { accessMode: "read only" } : undefined;

/** Which scope opened each transaction, so a tx can't be reused under a different tenant. */
const txScopes = new WeakMap<Transaction, Scope>();

function assertSameScope(tx: Transaction, scope: Scope): void {
  const opened = txScopes.get(tx);
  if (!opened) throw new Error("repository called with a transaction not opened by transaction()");
  const a = rlsSettings(opened);
  const b = rlsSettings(scope);
  if (
    roleFor(opened) !== roleFor(scope) ||
    a.scope !== b.scope ||
    a.userId !== b.userId ||
    a.shopId !== b.shopId ||
    a.viewSessionId !== b.viewSessionId
  ) {
    throw new Error(
      `transaction opened for ${opened.kind} scope reused for another scope (${scope.kind})`,
    );
  }
}

/** `separateWork`: code inside the transaction also used another connection, whose work a rollback doesn't undo. */
type TransactionFrame = { separateWork: boolean };
const insideTransaction = new AsyncLocalStorage<TransactionFrame>();

/** Called wherever a repository leaves the caller's transaction (a read counts too: it can't be told apart here). */
function noteSeparateWork(): void {
  const frame = insideTransaction.getStore();
  if (frame) frame.separateWork = true;
}

/** Errors that ended a `transaction()` before COMMIT, with no work on another connection. */
const rolledBackWhole = new WeakSet<object>();

/**
 * C-209 (P5-11): true when `err` was thrown inside a `transaction()` before its COMMIT and all the database work of
 * that call was in that one transaction, so nothing it did is saved. False for an error at COMMIT (the outcome is
 * unknown), after work on another connection, or from anywhere else.
 */
export const wasRolledBackWhole = (err: unknown): boolean =>
  typeof err === "object" && err !== null && rolledBackWhole.has(err);

/** Runs `fn` in one transaction for an authorised caller, with the scope's RLS settings applied first. */
export function transaction<T>(scope: Scope, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  noteSeparateWork(); // called inside another transaction: this one commits on its own
  const frame: TransactionFrame = { separateWork: false };
  return insideTransaction.run(frame, () =>
    dbAs(roleFor(scope)).transaction(async (tx) => {
      try {
        if (needsSettings(scope)) await applySettings(tx, scope);
        txScopes.set(tx, scope);
        return await fn(tx);
      } catch (err) {
        if (typeof err === "object" && err !== null) {
          // An inner transaction() may have marked the same error; the outer one decides again.
          if (frame.separateWork) rolledBackWhole.delete(err);
          else rolledBackWhole.add(err);
        }
        throw err;
      }
    }, txConfig(scope)),
  );
}

/**
 * Test hooks only (APP_ENV=test, `src/server/testing`): E2E runs no worker and the web process has no system pool
 * (P0-20), so a hook that must run a job's own repository code (P4-09 `broadcast-deliver` → `deliverToShops`) opens
 * its transaction on the owner connection it is given (`testOwnerDb()`, which only test code may import) and switches
 * to `moz_worker` (`SET LOCAL ROLE`) before `fn`, so the walls and guards are the worker's own. `setup` runs first,
 * as the connection's role, for fixture rows the worker may not write. Refused anywhere but APP_ENV=test.
 */
export function testWorkerTransaction<T>(
  owner: Database,
  scope: SystemScope,
  setup: (tx: Transaction) => Promise<void>,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (env().APP_ENV !== "test") throw new Error("testWorkerTransaction is for test hooks only");
  return insideTransaction.run({ separateWork: false }, () =>
    owner.transaction(async (tx) => {
      await setup(tx);
      await tx.execute(sql`SET LOCAL ROLE moz_worker`);
      txScopes.set(tx, scope);
      return fn(tx);
    }),
  );
}

/**
 * Runs one repository operation under `scope`: inside the caller's transaction when `tx` is given (it must
 * have been opened by `transaction()` for the same scope), otherwise in its own short transaction with the
 * RLS settings (tenant/public), or directly on the role's pool (auth/system: their policies don't read
 * settings).
 */
export async function withScope<T>(
  scope: Scope,
  fn: (q: Executor) => Promise<T>,
  tx?: Transaction,
): Promise<T> {
  if (tx) {
    assertSameScope(tx, scope);
    return fn(tx);
  }
  noteSeparateWork();
  const pool = dbAs(roleFor(scope));
  if (!needsSettings(scope)) return fn(pool);
  return pool.transaction(async (own) => {
    // Sequential on purpose: pipelining set_config with the query would save one round trip, but the send
    // order through drizzle is not guaranteed by construction (DECISIONS P0-20, scripts/rls-bench.ts).
    await applySettings(own, scope);
    return fn(own);
  }, txConfig(scope));
}

/**
 * A system sweep's consistent read (P1-17; P1-D close review): one `REPEATABLE READ, READ ONLY` transaction, so
 * every statement inside sees the same snapshot (a commit between two reads can't make them disagree) and the
 * database itself refuses any write (SQLSTATE 25006), not only the code's convention.
 */
export function readSnapshot<T>(scope: SystemScope, fn: (q: Executor) => Promise<T>): Promise<T> {
  return dbAs(roleFor(scope)).transaction((tx) => fn(tx), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

/**
 * An admin export's consistent read (P2-15 audit CSV, design check LOW 5): one `REPEATABLE READ, READ ONLY`
 * transaction under the admin scope's RLS settings, so a count and the rows streamed after it come from one snapshot
 * (a row committed meanwhile is in neither) and the database refuses any write. The caller audits the export in its
 * own transaction.
 */
export function adminSnapshot<T>(
  scope: AdminScope,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  noteSeparateWork();
  return insideTransaction.run({ separateWork: false }, () =>
    dbAs(roleFor(scope)).transaction(
      async (tx) => {
        await applySettings(tx, scope);
        txScopes.set(tx, scope);
        return fn(tx);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    ),
  );
}

/**
 * Cross-shop admin read (SECURITY §3): runs `fn` under the admin scope (RLS `app_is_admin()` checks an active
 * admin_members row) and writes one `admin.read` audit row in the same transaction, so a read that returns
 * data is always on record. Admin repositories read other shops' rows only through this.
 */
export function adminRead<T>(
  scope: AdminScope,
  what: {
    entity: string;
    entityId?: string;
    reason: string;
    /** Ids and names only (P4-08 M1: the filter names a list used, never their values). */
    meta?: Record<string, string | readonly string[]>;
  },
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return transaction(scope, async (tx) => {
    const result = await fn(tx);
    await audit(tx, {
      actor: scope,
      action: "admin.read",
      entity: what.entity,
      entityId: what.entityId ?? null,
      meta: { ...what.meta, reason: what.reason },
    });
    return result;
  });
}

/**
 * The pool of a role whose policies read no settings: `moz_auth` (identity tables) or `moz_worker` (BYPASSRLS).
 * Tenant and public scopes never get a raw pool (use `withScope` / `transaction`).
 */
export function poolFor(scope: AuthScope | SystemScope): Database {
  noteSeparateWork();
  return dbAs(roleFor(scope));
}

/**
 * True while code runs inside `transaction()`. Side effects that must only follow a commit (enqueueing jobs,
 * sending email) check this and refuse, so a rolled-back transaction can never leave a job pointing at rows
 * that do not exist.
 */
export const isInsideTransaction = (): boolean => insideTransaction.getStore() !== undefined;

const withExtra = (base: SQL, extra: ReadonlyArray<SQL | undefined>): SQL =>
  extra.length === 0 ? base : (and(base, ...extra) ?? base);

/** `column = scope.shopId` (plus optional extra conditions) for shop-owned rows (the team's, or a view-as read). */
export function inShop(
  column: AnyPgColumn,
  scope: ShopReadScope,
  ...extra: (SQL | undefined)[]
): SQL {
  return withExtra(eq(column, scope.shopId), extra);
}

/** `column = scope.userId` (plus optional extra conditions) for rows a customer owns. */
export function ownedBy(
  column: AnyPgColumn,
  scope: CustomerScope,
  ...extra: (SQL | undefined)[]
): SQL {
  return withExtra(eq(column, scope.userId), extra);
}
