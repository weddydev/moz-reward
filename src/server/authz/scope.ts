import "server-only";
import { dbProcess } from "@/server/db/process";
import {
  DEMO_BREW_OWNER_ID,
  DEMO_BREW_SHOP_ID,
  DEMO_MODERATOR_ID,
  DEMO_SEED_CUSTOMER_IDS,
  type DemoSeedCustomer,
} from "@/server/demo-ids";
import { env } from "@/server/env";
import type { VerifiedUnsubscribe } from "@/server/security/unsubscribe-token";
import type { AdminRole, ShopRole } from "./policies";

/**
 * Proof of authorisation (P0-03, SECURITY §3). Repositories only accept a scope, and a scope can only be made
 * by `requireCustomer` / `requireShopRole` / `requireAdminRole` (they call the mint functions below) or by an
 * explicit, greppable `systemScope("why")` for jobs and global configuration. The brand is type-level only:
 * a plain `{ userId }` object does not type-check where a scope is expected. ESLint keeps the mint functions
 * inside src/server/authz (and test support) and bans `as …Scope` casts everywhere else.
 */
declare const scopeBrand: unique symbol;
type Branded<T, K extends string> = Readonly<T> & { readonly [scopeBrand]: K };

export type CustomerScope = Branded<{ kind: "customer"; userId: string }, "customer">;
export type ShopScope = Branded<
  { kind: "shop"; userId: string; shopId: string; role: ShopRole },
  "shop"
>;
export type AdminScope = Branded<{ kind: "admin"; userId: string; role: AdminRole }, "admin">;
/**
 * An admin owner/support viewing one shop's dashboard read-only (P2-12 step C, plan §3). Its own kind, so the
 * compiler refuses it wherever a write takes `ShopScope`; read repositories take `ShopReadScope`. Minted only by the
 * shop page gate from an open `admin_view_sessions` row (the shop id comes from that row, never a cookie). The
 * database re-checks the row on every statement (`app_viewas_shop_id()`), and the transaction is READ ONLY.
 */
export type ViewAsScope = Branded<
  {
    kind: "viewas";
    userId: string;
    adminRole: Extract<AdminRole, "owner" | "support">;
    shopId: string;
    viewSessionId: string;
  },
  "viewas"
>;
/** What a dashboard read accepts: the shop's own team, or an admin viewing it read-only. */
export type ShopReadScope = ShopScope | ViewAsScope;
export type SystemScope = Branded<{ kind: "system"; reason: string }, "system">;
/** Rows anyone may see (active shop directory, global configuration). Grants nothing beyond public policies. */
export type PublicScope = Branded<{ kind: "public"; reason: string }, "public">;
/** Identity layer (src/server/auth): sessions, emails and roles looked up before any user scope exists. */
export type AuthScope = Branded<{ kind: "auth"; reason: string }, "auth">;
export type TenantScope = CustomerScope | ShopScope | AdminScope;
export type Scope = TenantScope | ViewAsScope | PublicScope | AuthScope | SystemScope;

export const mintCustomerScope = (v: { userId: string }): CustomerScope =>
  Object.freeze({ kind: "customer", userId: v.userId }) as CustomerScope;

export const mintShopScope = (v: { userId: string; shopId: string; role: ShopRole }): ShopScope =>
  Object.freeze({ kind: "shop", userId: v.userId, shopId: v.shopId, role: v.role }) as ShopScope;

export const mintAdminScope = (v: { userId: string; role: AdminRole }): AdminScope =>
  Object.freeze({ kind: "admin", userId: v.userId, role: v.role }) as AdminScope;

export const mintViewAsScope = (v: {
  userId: string;
  adminRole: ViewAsScope["adminRole"];
  shopId: string;
  viewSessionId: string;
}): ViewAsScope =>
  Object.freeze({
    kind: "viewas",
    userId: v.userId,
    adminRole: v.adminRole,
    shopId: v.shopId,
    viewSessionId: v.viewSessionId,
  }) as ViewAsScope;

/** True for an admin's read-only view of a shop (P2-12): pages skip writes during render [18]. */
export const isViewAs = (scope: ShopReadScope): scope is ViewAsScope => scope.kind === "viewas";

/** Owner-level reads (settings, team, kit): the shop's owner, or an admin viewing it read-only. Never for writes. */
export const readsAsOwner = (scope: ShopReadScope): boolean =>
  scope.kind === "viewas" || scope.role === "owner";

const realReason = (fn: string, reason: string): string => {
  if (reason.trim().length < 8) throw new Error(`${fn} needs a real reason`);
  return reason;
};

/**
 * Cross-shop work no user asked for (jobs, sweeps, the outbox relay). Runs as the `moz_worker` role
 * (BYPASSRLS), which only the worker and CLI processes can open (P0-20): in the web process a query under it
 * throws. ESLint allows this import only in src/server/jobs, src/worker, scripts and the files listed in
 * eslint.config.mjs (each with its reason). The reason is mandatory and greppable (`grep systemScope(`).
 */
export function systemScope(reason: string): SystemScope {
  return Object.freeze({
    kind: "system",
    reason: realReason("systemScope", reason),
  }) as SystemScope;
}

/**
 * The worker, or the integration tests' process (which runs worker code): an allow-list, so a new process kind (the
 * synthetic checks' CLI, P5-12 KI-272) is refused until someone decides otherwise.
 */
export const inJobProcess = (): boolean => {
  const kind = dbProcess();
  return kind === "worker" || kind === "test";
};

/**
 * P3-12: the weekly owner email reads its shop's KPIs as that shop's owner (the Analytics page's queries, under RLS
 * and the repeat-visitor definer's live role check), never with BYPASSRLS. Only system work can call it: it takes the
 * job's SystemScope, which no request can hold. The job reads the live owner row first, and the database re-checks
 * the role on every statement (`app_in_shop()`), so an owner removed since gets no rows. ESLint allows this import only
 * in src/server/services/weekly-owner-email-job.ts, and a forged job argument (`{} as never`) throws (P3-D close S1),
 * as does any call in the web process (P3-14, F-2; the integration tests' one process counts as a worker).
 */
export function ownerScopeForJob(
  job: SystemScope,
  v: { userId: string; shopId: string },
): ShopScope {
  if ((job as { kind?: unknown } | null | undefined)?.kind !== "system") {
    throw new Error("ownerScopeForJob needs the job's system scope");
  }
  // The runtime half of the ESLint rule (P3-D close re-review F-2): never in the web process, whatever reached it.
  if (!inJobProcess()) throw new Error("ownerScopeForJob runs in the worker only");
  return mintShopScope({ userId: v.userId, shopId: v.shopId, role: "owner" });
}

/** The environments where the demo seed may write as Brew & Bloom's owner (never production). */
const DEMO_SEED_ENVS: ReadonlySet<string> = new Set(["local", "test", "staging"]);

/**
 * P3-14 step B2 (human chose option a, 7 Dec; security design check APPROVE WITH CHANGES): the demo seed publishes
 * Brew & Bloom's offers through the offer service as its demo owner, under RLS and every service rule, because
 * moz_worker may not write `offers` (0103, C-301). No argument: it always names that one shop and owner, so no caller
 * can point it elsewhere. Throws outside local/test/staging and in the web process (the seed is a worker CLI; the
 * integration tests' one process counts as a worker). ESLint allows this import only in src/server/db/demo-engagement.ts.
 * The database re-checks the live owner row on every statement (`app_in_shop()`), so after the owner is gone it writes
 * nothing.
 */
export function ownerScopeForDemoSeed(): ShopScope {
  assertDemoSeedMint("ownerScopeForDemoSeed");
  return mintShopScope({ userId: DEMO_BREW_OWNER_ID, shopId: DEMO_BREW_SHOP_ID, role: "owner" });
}

/**
 * The demo seed's mints run only in local, test and staging, and never in the web process. Exported for the seed's
 * other privileged steps (P4-10 D2 security review MEDIUM 1: `removeListingPhotoFiles`); it mints nothing.
 */
export function assertDemoSeedMint(fn: string): void {
  const appEnv = env().APP_ENV;
  if (!DEMO_SEED_ENVS.has(appEnv)) {
    throw new Error(`${fn} is for local, test and staging only (APP_ENV=${appEnv})`);
  }
  if (!inJobProcess()) throw new Error(`${fn} runs in the worker only`);
}

/**
 * P4-10 D1 (security design check A): the demo market seed lists, reports, blocks, appeals and plays as one of a
 * closed set of demo people (`DEMO_SEED_CUSTOMER_IDS`: the demo customer, the seed-only sellers, four Brew & Bloom
 * regulars), through the real services under RLS. The key, not an id: no caller can name anyone else, and a forged key
 * (`{} as never`, `"__proto__"`) throws. Same guards as `ownerScopeForDemoSeed`; ESLint allows this import only in
 * src/server/db/demo-market.ts. The database re-checks the live user on every statement, so a removed person writes
 * nothing.
 */
export function customerScopeForDemoSeed(key: DemoSeedCustomer): CustomerScope {
  assertDemoSeedMint("customerScopeForDemoSeed");
  if (typeof key !== "string" || !Object.hasOwn(DEMO_SEED_CUSTOMER_IDS, key)) {
    throw new Error("customerScopeForDemoSeed: not a demo seed person");
  }
  return mintCustomerScope({ userId: DEMO_SEED_CUSTOMER_IDS[key] });
}

/**
 * P4-10 D1: the demo market seed's moderator decisions (approve first listings, remove a reported one), as the demo
 * moderator account through `decideItem` (moderator checks, definers, audit, notices). No argument: it always names
 * that account. Same guards; ESLint allows it only in src/server/db/demo-market.ts. The database re-checks the live
 * admin role on every statement, so once that account is gone it decides nothing.
 */
export function moderatorScopeForDemoSeed(): AdminScope {
  assertDemoSeedMint("moderatorScopeForDemoSeed");
  return mintAdminScope({ userId: DEMO_MODERATOR_ID, role: "moderator" });
}

/**
 * The weekly owner email's one-click unsubscribe (plan `docs/plans/weekly-unsubscribe.md` §5): the signed token is the
 * only authority (mailbox providers POST without a session), so the write runs as the owner the token names, under
 * RLS. `VerifiedUnsubscribe` exists only from `verifyUnsubscribeToken` (a cast to it is an ESLint error), and ESLint
 * allows this import only in src/server/services/weekly-unsubscribe.ts. The database re-checks the live owner row on
 * every statement (`app_in_shop()`, `app_shop_role()`, `shops_team_guard`), so an ex-owner's token changes nothing.
 */
export function ownerScopeForUnsubscribe(verified: VerifiedUnsubscribe): ShopScope {
  return mintShopScope({ userId: verified.userId, shopId: verified.shopId, role: "owner" });
}

/** Public reads (shop directory, feature flags): RLS shows only rows every visitor may see. */
export function publicScope(reason: string): PublicScope {
  return Object.freeze({
    kind: "public",
    reason: realReason("publicScope", reason),
  }) as PublicScope;
}

/**
 * The identity layer's scope (moz_auth role: identity tables, read-only roles, append-only audit/outbox).
 * ESLint allows it only in src/server/auth (C-12).
 */
export function authScope(reason: string): AuthScope {
  return Object.freeze({ kind: "auth", reason: realReason("authScope", reason) }) as AuthScope;
}

/** Audit actor fields for a scope (actor_role is free text in audit_logs). */
export function auditActor(scope: Scope): { actorId: string | null; actorRole: string } {
  switch (scope.kind) {
    case "customer":
      return { actorId: scope.userId, actorRole: "customer" };
    case "shop":
      return { actorId: scope.userId, actorRole: `shop:${scope.role}` };
    case "admin":
      return { actorId: scope.userId, actorRole: `admin:${scope.role}` };
    case "viewas":
      return { actorId: scope.userId, actorRole: `admin:${scope.adminRole}` };
    case "system":
      return { actorId: null, actorRole: "system" };
    case "public":
      return { actorId: null, actorRole: "public" };
    case "auth":
      return { actorId: null, actorRole: "auth" };
  }
}

const SHOP_ROLES: readonly ShopRole[] = ["owner", "staff"];
const ADMIN_ROLES: readonly AdminRole[] = ["owner", "support", "moderator", "finance"];
const isShopRole = (r: string | null): r is ShopRole =>
  r !== null && (SHOP_ROLES as readonly string[]).includes(r);
const isAdminRole = (r: string | null): r is AdminRole =>
  r !== null && (ADMIN_ROLES as readonly string[]).includes(r);

/**
 * The tenant scope an outbox row was written under (P0-20, C-30), for the worker to run that row's tenant job
 * with. Null when the row was not written by a tenant scope or its fields are incomplete: the job is refused.
 * The database re-checks the role on every query (RLS `app_in_shop()` / `app_is_admin()`), so a scope rebuilt
 * for someone who lost the role since gets no rows.
 */
export function tenantScopeFromOutbox(row: {
  scopeKind: string;
  scopeUserId: string | null;
  scopeShopId: string | null;
  scopeRole: string | null;
}): TenantScope | null {
  const userId = row.scopeUserId;
  if (!userId) return null;
  switch (row.scopeKind) {
    case "customer":
      return mintCustomerScope({ userId });
    case "shop":
      return row.scopeShopId && isShopRole(row.scopeRole)
        ? mintShopScope({ userId, shopId: row.scopeShopId, role: row.scopeRole })
        : null;
    case "admin":
      return isAdminRole(row.scopeRole) ? mintAdminScope({ userId, role: row.scopeRole }) : null;
    default:
      return null;
  }
}
