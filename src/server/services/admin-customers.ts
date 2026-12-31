import "server-only";
import { COUNTRY_CODES } from "@/lib/countries";
import { CUSTOMER_NAME_MIN, customerSearchKind } from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import { reasonProblem } from "@/lib/shop-admin";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { adminRead, transaction } from "@/server/repos/_base";
import { listUserRecoveries, type RecoveryView } from "@/server/repos/account-recoveries";
import {
  type AdminCustomerAuditRow,
  type AdminCustomerBlock,
  type AdminCustomerCursor,
  type AdminCustomerFilters,
  type AdminCustomerListItem,
  type AdminCustomerMatch,
  type AdminCustomerMembership,
  blockUser,
  hasCustomerFilter,
  listAdminCustomerAudit,
  listAdminCustomerBlocks,
  listAdminCustomerMemberships,
  listPendingDataRequests,
  type PendingDataRequestItem,
  readAdminCustomerAccount,
  searchAdminCustomers,
  unblockUser,
} from "@/server/repos/admin-customers";
import { type DataRequestView, listUserDataRequests } from "@/server/repos/data-requests";
import { openField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "@/server/services/audit";
import { foldForLength } from "@/server/services/customer-search";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { maskPhone, parseMobile } from "@/server/services/phone";

/*
 * Admin customer tools (P2-13, PRODUCT §16–17; plan docs/phases/P2-13-plan.md). Each action is one transaction
 * through a definer that re-checks the role (0071) and an audit row that never carries PII or the admin's free
 * text: a block's reason stays in `account_blocks`, where erasure can null it (design check M9).
 */

/** Lookup, detail, block and unblock (PRODUCT §16 "Customers"; plan §1): admin owner and support. */
export const CUSTOMER_ACTORS: readonly AdminRole[] = ["owner", "support"];

export const ADMIN_CUSTOMER_MESSAGES = {
  missing: "That customer couldn't be found.",
  erased: "This account has been erased.",
  admin: "Admin accounts are managed on the Team page.",
  team: "This account is on a shop's team, so it can't be blocked as a customer.",
  already: "This account is already blocked.",
  notBlocked: "This account isn't blocked.",
} as const;

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

/** The trimmed reason, or a field error (10–500 characters). */
function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  const problem = reasonProblem(trimmed);
  if (problem) throw new AppError("VALIDATION", problem, { reason: [problem] });
  return trimmed;
}

export type BlockInput = { userId: string; reason: string; ip: string };

/** Blocks a customer account: no sign-in from now on, every session ended (plan §3). */
// admin-scope: an audited action on the one account named
export async function blockCustomer(
  scope: AdminScope,
  input: BlockInput,
): Promise<{ blocked: true }> {
  requireRole(scope, CUSTOMER_ACTORS);
  const reason = cleanReason(input.reason);
  await transaction(scope, async (tx) => {
    const blockId = newId();
    const outcome = await blockUser(scope, tx, { id: blockId, userId: input.userId, reason });
    switch (outcome) {
      case "blocked":
        break;
      case "missing":
        throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
      case "already":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.already);
      case "erased":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
      case "admin":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.admin);
      case "team":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.team);
      default: {
        const unhandled: never = outcome;
        throw new Error(`blockCustomer: unhandled outcome ${String(unhandled)}`);
      }
    }
    await audit(tx, {
      actor: scope,
      action: "customer.block",
      entity: "user",
      entityId: input.userId,
      meta: { blockId, reasonLength: reason.length },
      ip: input.ip,
    });
  });
  // The Market's cached visitor pages drop the seller's listings at once (P4-01 review L6); photos: the sweep.
  await bumpMarketFeed();
  return { blocked: true };
}

/** Ends a customer account's block: it can sign in again (plan §3). */
// admin-scope: an audited action on the one account named
export async function unblockCustomer(
  scope: AdminScope,
  input: BlockInput,
): Promise<{ unblocked: true }> {
  requireRole(scope, CUSTOMER_ACTORS);
  const reason = cleanReason(input.reason);
  await transaction(scope, async (tx) => {
    const outcome = await unblockUser(scope, tx, { userId: input.userId, reason });
    switch (outcome) {
      case "unblocked":
        break;
      case "missing":
        throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
      case "not_blocked":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.notBlocked);
      case "erased":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES.erased);
    }
    await audit(tx, {
      actor: scope,
      action: "customer.unblock",
      entity: "user",
      entityId: input.userId,
      meta: { reasonLength: reason.length },
      ip: input.ip,
    });
  });
  await bumpMarketFeed();
  return { unblocked: true };
}

/** Searches per admin (plan §2 [14]): fails closed, a refusal is audited. */
export const CUSTOMER_SEARCH_LIMIT = { max: 60, windowSec: 600 } as const;
export const CUSTOMER_PAGE_SIZE = 20;

export type CustomerSearchRequest = {
  q: string;
  filters: AdminCustomerFilters;
  after: AdminCustomerCursor | null;
  ip: string;
};

export type CustomerSearchResult = {
  /** "invalid": the box holds something that can't be searched (too short, a malformed email…). */
  kind: ReturnType<typeof customerSearchKind>["kind"] | "filters";
  items: AdminCustomerListItem[];
  next: AdminCustomerCursor | null;
};

/** What the database matches on; null = nothing to search (no query and no filter, or an unusable query). */
function toMatch(q: string): { kind: CustomerSearchResult["kind"]; match: AdminCustomerMatch } {
  if (!q.trim()) return { kind: "filters", match: { kind: "none" } };
  const s = customerSearchKind(q);
  switch (s.kind) {
    case "email":
      return { kind: "email", match: { kind: "email", email: s.email } };
    case "phone": {
      // A stored number is found whatever countries are on (IC-1, M2).
      const parsed = parseMobile(s.phone, { defaultCountry: "GB", allowed: COUNTRY_CODES });
      return parsed.ok
        ? { kind: "phone", match: { kind: "phone", phoneHash: phoneBlindIndex(parsed.e164) } }
        : { kind: "invalid", match: { kind: "none" } };
    }
    case "member":
      return {
        kind: "member",
        match: {
          kind: "member",
          memberId: s.memberId,
          nameTerm: s.name,
        },
      };
    case "name":
      // Counted as the database reads it: a letter and its accent are one, and would match nearly everyone.
      return Array.from(foldForLength(s.name).trim()).length < CUSTOMER_NAME_MIN
        ? { kind: "invalid", match: { kind: "none" } }
        : { kind: "name", match: { kind: "name", nameTerm: s.name } };
    case "invalid":
      return { kind: "invalid", match: { kind: "none" } };
  }
}

/**
 * The admin Customers lookup (PRODUCT §16; plan §2). Rate-limited per admin, fail closed (a PII endpoint). The
 * audit row holds the kind, the count and the returned user ids, never the query [14].
 */
// admin-scope: an audited lookup across customer accounts
export async function searchCustomers(
  scope: AdminScope,
  req: CustomerSearchRequest,
): Promise<CustomerSearchResult> {
  requireRole(scope, CUSTOMER_ACTORS);
  const { kind, match } = toMatch(req.q);
  const hasFilter = hasCustomerFilter(req.filters);
  if (kind === "invalid" || (kind === "filters" && !hasFilter))
    return { kind, items: [], next: null };
  try {
    await limitOrThrow({
      key: `admin:customer-search:${scope.userId}`,
      ...CUSTOMER_SEARCH_LIMIT,
      onError: "closed",
    });
  } catch (err) {
    await transaction(scope, (tx) =>
      audit(tx, {
        actor: scope,
        action: "customer.search_refused",
        entity: "user",
        entityId: null,
        meta: { kind },
        ip: req.ip,
      }),
    );
    throw err;
  }
  return transaction(scope, async (tx) => {
    const rows = await searchAdminCustomers(scope, tx, {
      match,
      filters: req.filters,
      after: req.after,
      limit: CUSTOMER_PAGE_SIZE + 1,
    });
    const items = rows.slice(0, CUSTOMER_PAGE_SIZE);
    const last = items.at(-1);
    await audit(tx, {
      actor: scope,
      action: "customer.search",
      entity: "user",
      entityId: null,
      meta: { kind, count: items.length, userIds: items.map((i) => i.userId) },
      ip: req.ip,
    });
    return {
      kind,
      items,
      next: rows.length > CUSTOMER_PAGE_SIZE && last ? { name: last.name, id: last.userId } : null,
    };
  });
}

export type CustomerState = "active" | "blocked" | "erased";

export type AdminCustomerDetail = {
  userId: string;
  state: CustomerState;
  isAdmin: boolean;
  name: string;
  email: string | null;
  emailVerified: boolean;
  memberId: string | null;
  maskedPhone: string | null;
  birthdayMonth: number | null;
  createdAt: Date;
  lastSignInAt: Date | null;
  /** Flagged after 24 months without a sign-in: listed for review, never erased automatically (DECISIONS 3 Dec). */
  inactiveSince: Date | null;
  /** An export or deletion request is still pending: a deletion one makes the state "erasure pending". */
  erasurePending: boolean;
  memberships: AdminCustomerMembership[];
  blocks: AdminCustomerBlock[];
  /** Export and deletion requests, newest first (the last 20). */
  requests: DataRequestView[];
  /** Recovery requests, newest first (the last 20; the new address only ever masked). */
  recoveries: RecoveryView[];
  history: AdminCustomerAuditRow[];
};

/** How many requests and recoveries the customer page lists. */
export const CUSTOMER_DETAIL_ROWS = 20;

/** A sealed phone as the admin sees it: masked; a value that won't open shows as unavailable, never an error. */
function maskedPhoneOf(
  userId: string,
  phone: { ciphertext: string; keyId: string } | null,
): string | null {
  if (!phone) return null;
  try {
    return maskPhone(openField(fieldKeyring(), phone, profilePhoneContext(userId)));
  } catch {
    return "Unavailable";
  }
}

/** One customer's page (plan §2): audited read; an erased account shows no PII at all. */
// admin-scope: an audited read of the one account named
export async function readAdminCustomerDetail(
  scope: AdminScope,
  userId: string,
): Promise<AdminCustomerDetail | null> {
  requireRole(scope, CUSTOMER_ACTORS);
  return adminRead(
    scope,
    { entity: "user", entityId: userId, reason: "customers.view" },
    async (tx) => {
      const account = await readAdminCustomerAccount(scope, tx, userId);
      if (!account) return null;
      // One transaction = one connection: the reads run one after another.
      const memberships = await listAdminCustomerMemberships(scope, tx, userId);
      const blocks = await listAdminCustomerBlocks(scope, tx, userId);
      const history = await listAdminCustomerAudit(scope, tx, userId);
      const requests = await listUserDataRequests(scope, userId, CUSTOMER_DETAIL_ROWS, tx);
      const recoveries = await listUserRecoveries(scope, userId, CUSTOMER_DETAIL_ROWS, tx);
      const erased = account.erasedAt !== null;
      const p = account.profile;
      return {
        userId: account.userId,
        state: erased ? "erased" : account.blockedAt ? "blocked" : "active",
        isAdmin: account.isAdmin,
        name: erased ? "Former member" : (p?.fullName ?? account.name),
        email: erased ? null : account.email,
        emailVerified: account.emailVerified,
        memberId: erased ? null : (p?.memberId ?? null),
        maskedPhone: erased ? null : maskedPhoneOf(account.userId, p?.phone ?? null),
        birthdayMonth: erased ? null : (p?.birthdayMonth ?? null),
        createdAt: account.createdAt,
        lastSignInAt: account.lastSignInAt,
        inactiveSince: erased ? null : account.inactiveFlaggedAt,
        erasurePending:
          !erased && requests.some((r) => r.kind === "deletion" && r.status === "pending"),
        memberships,
        blocks: erased ? blocks.map((b) => ({ ...b, reason: null, unblockReason: null })) : blocks,
        requests,
        recoveries,
        history,
      };
    },
  );
}

/** How many pending requests the requests page lists (more than a month's worth at the expected volume). */
export const PENDING_REQUESTS_MAX = 200;

/**
 * Every pending export and deletion request by due date, overdue first (plan §8, `/admin/customers/requests`):
 * admin owner and support, audited.
 */
// admin-scope: an audited read of the pending requests the admin roles may already see (RLS)
export async function listPendingCustomerRequests(
  scope: AdminScope,
): Promise<{ items: PendingDataRequestItem[]; capped: boolean }> {
  requireRole(scope, CUSTOMER_ACTORS);
  return adminRead(scope, { entity: "data_request", reason: "customers.requests" }, async (tx) => {
    const rows = await listPendingDataRequests(scope, tx, PENDING_REQUESTS_MAX + 1);
    return {
      items: rows.slice(0, PENDING_REQUESTS_MAX),
      capped: rows.length > PENDING_REQUESTS_MAX,
    };
  });
}
