import "server-only";
import { z } from "zod";
import {
  FRAUD_CONTACT_MESSAGE_MAX,
  type FraudFailableResolution,
  suspendCustomerFits,
} from "@/lib/fraud/flags";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { codePoints } from "@/lib/offers/rules";
import { decodeCursor, encodeCursor } from "@/lib/page-cursor";
import { reasonProblem } from "@/lib/shop-admin";
import { addDays, londonInstant } from "@/lib/time";
import { consumeStepUp, type FraudFlagStepUpTarget } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import type { ReversalReason } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { adminRead, transaction } from "@/server/repos/_base";
import { blockUser } from "@/server/repos/admin-customers";
import {
  type FlagSeverity,
  type FlagStatus,
  listMonitorFlags,
  lockMonitorFlag,
  type MonitorFlag,
  type MonitorFlagDetail,
  type MonitorListItem,
  readGameSessionForAdmin,
  readMonitorFlag,
  readTeamRowForAdmin,
  resolveMonitorFlag,
} from "@/server/repos/fraud-monitor";
import { limitOrThrow } from "@/server/security/rate-limit";
import { ADMIN_CUSTOMER_MESSAGES } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";

/*
 * The fraud monitor's admin side (P4-08 plan docs/plans/p4-08.md §4; design check 11 Dec M1, M7–M10, S6; PRODUCT §16
 * "Fraud"). Every action takes the flag id and a note, reason or message only; every target (receipt, customer, team
 * member, shop, game session) is read from the flag row under a row lock, with a fit check per action. Review outcomes
 * (dismiss, confirm) and the customer suspension (P2-13 block, one transaction) finish here; a reversal, a staff
 * suspension and a game-session void go to the worker as `{ flagId }` through a pending state, which the worker
 * finishes or fails (`action_failed`, retryable to the same pending state). "Contact shop" closes the flag here and the
 * worker delivers the in-app notice (or fails it the same way). The database is the wall behind each rule: the narrowed flag policy, the column
 * grants and `fraud_flags_resolve_guard` (per role, M8).
 */

/** Read flags, dismiss, confirm with no action (route matrix, DECISIONS 12 Nov). */
export const FRAUD_READERS: readonly AdminRole[] = ["owner", "support", "moderator"];
/** Money, account and team actions, contact and void, retry (plan §10.10). Finance: nothing. */
export const FRAUD_ACTORS: readonly AdminRole[] = ["owner", "support"];

export const FRAUD_PAGE_SIZE = 50;
/** SECURITY §6: flag writes per admin, fail closed (503 + Retry-After). One bucket for every write action. */
export const FRAUD_WRITE_LIMIT = { max: 60, windowSec: 60 * 60 } as const;
/** SECURITY §6: list and detail reads per admin, fail open (read-only, admin-only). */
export const FRAUD_READ_LIMIT = { max: 300, windowSec: 60 } as const;
/** A note on a review outcome (audit row only, masked by the Audit log viewer). */
export const FRAUD_NOTE_MAX = 500;

export const FRAUD_MESSAGES = {
  notFound: "That flag couldn't be found.",
  handled: "Already handled by another admin. Reload to see where it stands.",
  noteRequired: "Add a note saying why you're dismissing this flag.",
  noteTooLong: `Keep the note under ${String(FRAUD_NOTE_MAX)} characters.`,
  notReceipt: "Only a flag about a receipt can have its award reversed.",
  noSubject: "This flag doesn't name a customer account.",
  teamSubject: "This account is on a shop's team, so it can't be suspended as a customer.",
  noShop: "This flag doesn't name a shop.",
  noStaff: "This flag doesn't name a team member.",
  ownerStaff: "This member is the shop's owner. Use Shops → suspend shop instead.",
  memberLeft: "Member has already left.",
  notMember: "This person isn't on that shop's team.",
  notGame: "Only a game flag with a scored session of its player can be voided.",
  messageRequired: "Write the message for the shop.",
  messageTooLong: `Keep the message under ${String(FRAUD_CONTACT_MESSAGE_MAX)} characters.`,
  notFailed: "Only a failed action can be retried.",
  stepUp: "Please confirm it's you with your authenticator app first.",
} as const;

const GAME_RULES: ReadonlySet<string> = new Set([
  FRAUD_RULES.gameScoreImplausible,
  FRAUD_RULES.gameScorePattern,
]);
const KNOWN_RULES: ReadonlySet<string> = new Set(Object.values(FRAUD_RULES));
const STATUSES: readonly FlagStatus[] = ["open", "dismissed", "confirmed"];
const SEVERITIES: readonly FlagSeverity[] = ["low", "medium", "high"];
const uuid = z.uuid();
const isoDay = z.iso.date();

/** The worker's job for each action that can fail (a retry asks for the same one again). */
const RETRY_JOB = {
  reversal_requested: "flag-reverse",
  staff_suspension_requested: "flag-staff-suspend",
  void_requested: "game-void",
  shop_contacted: "flag-contact",
} as const satisfies Record<FraudFailableResolution, string>;
/** The step-up each retry needs (reversal and staff suspension; a void or a message needs none). */
const RETRY_STEP_UP: Partial<Record<FraudFailableResolution, FraudFlagStepUpTarget["purpose"]>> = {
  reversal_requested: "fraud-reverse",
  staff_suspension_requested: "fraud-staff-suspend",
};

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const field = (name: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [name]: [message] });

/** Control and bidi/format characters out (the newline stays); the zero-width joiner stays for emoji. */
const UNSAFE_TEXT = /(?![\n‍])[\p{Cc}\p{Cf}]/gu;
const plainText = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(UNSAFE_TEXT, "").trim();

/** An optional note (≤ 500 characters after cleaning); `required` for a dismissal. */
function cleanNote(note: string | undefined, required: boolean): string | null {
  const text = plainText(note ?? "");
  if (text === "") {
    if (required) throw field("note", FRAUD_MESSAGES.noteRequired);
    return null;
  }
  if (codePoints(text) > FRAUD_NOTE_MAX) throw field("note", FRAUD_MESSAGES.noteTooLong);
  return text;
}

/** P2-13's block reason rule (10–500 characters). */
function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  const problem = reasonProblem(trimmed);
  if (problem) throw field("reason", problem);
  return trimmed;
}

/** The message to a shop: plain text, 1–500 characters (the database CHECK repeats both). */
function cleanMessage(message: string): string {
  const text = plainText(message);
  if (text === "") throw field("message", FRAUD_MESSAGES.messageRequired);
  if (codePoints(text) > FRAUD_CONTACT_MESSAGE_MAX)
    throw field("message", FRAUD_MESSAGES.messageTooLong);
  return text;
}

const parseFlagId = (raw: string): string => {
  const parsed = uuid.safeParse(raw);
  if (!parsed.success) throw new AppError("NOT_FOUND", FRAUD_MESSAGES.notFound);
  return parsed.data.toLowerCase();
};

/** The database refused a transition (a race the row lock didn't serialise, or a role the guard refuses). */
function guardError(err: unknown): never {
  const e = err as { code?: string; cause?: { code?: string } };
  const code = e.cause?.code ?? e.code;
  if (code === "55000") throw new AppError("CONFLICT", FRAUD_MESSAGES.handled);
  if (code === "42501") throw new AppError("FORBIDDEN");
  throw err;
}

async function writeLimit(scope: AdminScope): Promise<void> {
  await limitOrThrow({
    key: `admin:fraud-write:${scope.userId}`,
    ...FRAUD_WRITE_LIMIT,
    onError: "closed",
  });
}

async function readLimit(scope: AdminScope): Promise<void> {
  await limitOrThrow({
    key: `admin:fraud-read:${scope.userId}`,
    ...FRAUD_READ_LIMIT,
    onError: "open",
  });
}

/**
 * One write: the role, the shared write limit (counted before the flag is read), then the flag row-locked in the
 * admin's transaction for `fn`. A flag the admin can't see is NOT_FOUND. An action that cleans its input first
 * checks the role before that as well (P4-C close code review L5): a role that may not act is told FORBIDDEN, never a
 * VALIDATION that would describe the form it can't use; the check here keeps every write behind the role, whatever
 * its caller did first.
 */
async function onFlag<T>(
  scope: AdminScope,
  roles: readonly AdminRole[],
  rawFlagId: string,
  fn: (tx: Transaction, flag: MonitorFlag) => Promise<T>,
): Promise<T> {
  requireRole(scope, roles);
  await writeLimit(scope);
  const flagId = parseFlagId(rawFlagId);
  try {
    // admin-scope: an audited action on the one flag named, locked for its transaction
    return await transaction(scope, async (tx) => {
      const flag = await lockMonitorFlag(scope, flagId, tx);
      if (!flag) throw new AppError("NOT_FOUND", FRAUD_MESSAGES.notFound);
      return fn(tx, flag);
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    return guardError(err);
  }
}

function requireOpen(flag: MonitorFlag): void {
  if (flag.status !== "open") throw new AppError("CONFLICT", FRAUD_MESSAGES.handled);
}

/** Compare-and-set from `open` (the guard checks the transition and role again). */
async function closeOpen(
  scope: AdminScope,
  tx: Transaction,
  flag: MonitorFlag,
  set: Parameters<typeof resolveMonitorFlag>[3],
): Promise<void> {
  const moved = await resolveMonitorFlag(
    scope,
    flag.id,
    { status: "open", resolution: null },
    set,
    tx,
  );
  if (!moved) throw new AppError("CONFLICT", FRAUD_MESSAGES.handled);
}

async function requireStepUp(
  scope: AdminScope,
  sessionId: string | undefined,
  flagId: string,
  purpose: FraudFlagStepUpTarget["purpose"],
): Promise<void> {
  const granted = sessionId
    ? await consumeStepUp({ sessionId, userId: scope.userId, flagId, purpose })
    : false;
  if (!granted) throw new AppError("MFA_REQUIRED", FRAUD_MESSAGES.stepUp);
}

type Ip = { ip: string };

// ── reads (M1: one `admin.read` per list page with the filter names, one per detail with the flag id) ─────────────

export type FraudListQuery = {
  status?: string | undefined;
  severity?: string | undefined;
  rule?: string | undefined;
  shopId?: string | undefined;
  /** UK days (YYYY-MM-DD), both inclusive. */
  from?: string | undefined;
  to?: string | undefined;
  /** The keyset cursor of the next page (`next` of the previous one). */
  before?: string | undefined;
};

export type FraudListPage = { items: MonitorListItem[]; next: string | null };

/** The instant a UK day starts. */
const dayStart = (day: string): Date => new Date(londonInstant(Date.parse(`${day}T00:00:00Z`)));

/**
 * One page of the monitor's queue (newest first, 50 a page). Unknown filter values are ignored (a hand-edited URL is
 * the default view, never an error). The audit row names the filters used, never their values.
 */
export async function listFraudFlags(
  scope: AdminScope,
  query: FraudListQuery,
): Promise<FraudListPage> {
  requireRole(scope, FRAUD_READERS);
  await readLimit(scope);
  const status = STATUSES.find((s) => s === query.status) ?? "open";
  const severity = SEVERITIES.find((s) => s === query.severity);
  const rule = query.rule && KNOWN_RULES.has(query.rule) ? query.rule : undefined;
  const shopId = uuid.safeParse(query.shopId).success ? query.shopId?.toLowerCase() : undefined;
  const from = isoDay.safeParse(query.from).success ? query.from : undefined;
  const to = isoDay.safeParse(query.to).success ? query.to : undefined;
  const after = decodeCursor(query.before);
  const used = [
    "status",
    ...(severity ? ["severity"] : []),
    ...(rule ? ["rule"] : []),
    ...(shopId ? ["shop"] : []),
    ...(from ? ["from"] : []),
    ...(to ? ["to"] : []),
    ...(after ? ["page"] : []),
  ];
  const rows = await adminRead(
    scope,
    { entity: "fraud_flag", reason: "fraud monitor list", meta: { filters: used } },
    (tx) =>
      listMonitorFlags(
        scope,
        {
          status,
          severity,
          rule,
          shopId,
          from: from ? dayStart(from) : undefined,
          before: to ? dayStart(addDays(to, 1)) : undefined,
          after,
        },
        FRAUD_PAGE_SIZE + 1,
        tx,
      ),
  );
  const items = rows.slice(0, FRAUD_PAGE_SIZE);
  const last = items.at(-1);
  return {
    items,
    next:
      rows.length > FRAUD_PAGE_SIZE && last
        ? encodeCursor({ at: last.cursorAt, id: last.id })
        : null,
  };
}

/** Which actions fit this flag (the detail's buttons; each action checks again under its row lock). */
export type FraudFlagFits = {
  reverse: boolean;
  suspendCustomer: boolean;
  suspendStaff: boolean;
  contactShop: boolean;
  voidGameSession: boolean;
  retry: boolean;
};

export type FraudFlagDetail = MonitorFlagDetail & { fits: FraudFlagFits };

const sessionIdOf = (flag: MonitorFlag): string | null => {
  const parsed = uuid.safeParse(flag.details["sessionId"]);
  return parsed.success ? parsed.data.toLowerCase() : null;
};

/** One flag with its evidence, linked records and which actions fit it. */
export async function readFraudFlagDetail(
  scope: AdminScope,
  rawFlagId: string,
): Promise<FraudFlagDetail> {
  requireRole(scope, FRAUD_READERS);
  await readLimit(scope);
  const flagId = parseFlagId(rawFlagId);
  const flag = await adminRead(
    scope,
    { entity: "fraud_flag", entityId: flagId, reason: "fraud monitor flag detail" },
    (tx) => readMonitorFlag(scope, flagId, tx),
  );
  if (!flag) throw new AppError("NOT_FOUND", FRAUD_MESSAGES.notFound);
  const open = flag.status === "open";
  return {
    ...flag,
    fits: {
      reverse: open && flag.entity === "receipt" && !flag.receiptReversed,
      suspendCustomer: suspendCustomerFits(flag),
      suspendStaff: open && flag.staffUserId !== null && flag.shopId !== null,
      contactShop: open && flag.shopId !== null,
      voidGameSession:
        open &&
        GAME_RULES.has(flag.rule) &&
        flag.subjectUserId !== null &&
        sessionIdOf(flag) !== null,
      retry: flag.resolution === "action_failed",
    },
  };
}

// ── review outcomes (owner, support, moderator) ──────────────────────────────────────────────────────────────────

/** Dismisses an open flag: a note is required and goes to the audit row only (plan §4). */
export async function dismissFraudFlag(
  scope: AdminScope,
  input: { flagId: string; note: string } & Ip,
): Promise<{ status: "dismissed" }> {
  requireRole(scope, FRAUD_READERS);
  const note = cleanNote(input.note, true);
  return onFlag(scope, FRAUD_READERS, input.flagId, async (tx, flag) => {
    requireOpen(flag);
    await closeOpen(scope, tx, flag, { status: "dismissed", resolution: "dismissed" });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.dismiss",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, note },
      ip: input.ip,
    });
    return { status: "dismissed" as const };
  });
}

/** Confirms an open flag with no further action (an optional note, audit row only). */
export async function confirmFraudFlag(
  scope: AdminScope,
  input: { flagId: string; note?: string | undefined } & Ip,
): Promise<{ status: "confirmed" }> {
  requireRole(scope, FRAUD_READERS);
  const note = cleanNote(input.note, false);
  return onFlag(scope, FRAUD_READERS, input.flagId, async (tx, flag) => {
    requireOpen(flag);
    await closeOpen(scope, tx, flag, { status: "confirmed", resolution: "no_action" });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.confirm",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, ...(note === null ? {} : { note }) },
      ip: input.ip,
    });
    return { status: "confirmed" as const };
  });
}

// ── actions (owner, support) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Asks the worker to reverse the flagged receipt's award (step-up `fraud-reverse`): a receipt flag only, the receipt
 * being the flag's own entity. The preset reason rides in this audit row; the job carries the flag id only.
 */
export async function reverseFraudFlagAward(
  scope: AdminScope,
  input: { flagId: string; reason: ReversalReason; sessionId: string | undefined } & Ip,
): Promise<{ resolution: "reversal_requested" }> {
  return onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    if (flag.entity !== "receipt") throw new AppError("VALIDATION", FRAUD_MESSAGES.notReceipt);
    requireOpen(flag);
    await closeOpen(scope, tx, flag, { status: "confirmed", resolution: "reversal_requested" });
    await writeOutbox(scope, tx, "fraud", "flag-reverse", { flagId: flag.id });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.reverse",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, reason: input.reason },
      ip: input.ip,
    });
    await requireStepUp(scope, input.sessionId, flag.id, "fraud-reverse");
    return { resolution: "reversal_requested" as const };
  });
}

/**
 * Suspends the flag's customer (P2-13 block, user from `subject_user_id`): the block, the flag and both audit rows in
 * one transaction (M9); any failure rolls back all of it. The reason stays in `account_blocks` (erasable), as P2-13.
 */
export async function suspendFraudFlagCustomer(
  scope: AdminScope,
  input: { flagId: string; reason: string } & Ip,
): Promise<{ resolution: "customer_suspended" }> {
  requireRole(scope, FRAUD_ACTORS);
  const reason = cleanReason(input.reason);
  const out = await onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    const userId = flag.subjectUserId;
    if (userId === null) throw new AppError("VALIDATION", FRAUD_MESSAGES.noSubject);
    requireOpen(flag);
    const blockId = newId();
    // admin-scope: the definer blocks the one account the flag names. A customer only: rule 6b can name a team
    // member, whose whole account a block would shut (review L3); the definer refuses one with 'team', under the
    // invite acceptances' lock, so an invite accepted meanwhile can't slip past (P4-09 MUST 1).
    const outcome = await blockUser(scope, tx, { id: blockId, userId, reason });
    switch (outcome) {
      case "blocked":
        break;
      case "missing":
        throw new AppError("NOT_FOUND", ADMIN_CUSTOMER_MESSAGES.missing);
      case "team":
        throw new AppError("VALIDATION", FRAUD_MESSAGES.teamSubject);
      case "already":
      case "erased":
      case "admin":
        throw new AppError("CONFLICT", ADMIN_CUSTOMER_MESSAGES[outcome]);
      default: {
        const unhandled: never = outcome;
        throw new Error(`suspendFraudFlagCustomer: unhandled outcome ${String(unhandled)}`);
      }
    }
    await closeOpen(scope, tx, flag, { status: "confirmed", resolution: "customer_suspended" });
    await audit(tx, {
      actor: scope,
      action: "customer.block",
      entity: "user",
      entityId: userId,
      meta: { blockId, reasonLength: reason.length, flagId: flag.id },
      ip: input.ip,
    });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.act",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, blockId },
      ip: input.ip,
    });
    return { resolution: "customer_suspended" as const };
  });
  // The Market's cached visitor pages drop the seller's listings at once (as blockCustomer).
  await bumpMarketFeed();
  return out;
}

/**
 * Asks the worker to suspend the flag's team member at the flag's shop (step-up `fraud-staff-suspend`). Checked here,
 * under the lock: an active, non-owner member of `flag.shop_id` (an owner → Shops; left → said so; anyone else → not on
 * that team). The worker checks again before it deactivates.
 */
export async function suspendFraudFlagStaff(
  scope: AdminScope,
  input: { flagId: string; note?: string | undefined; sessionId: string | undefined } & Ip,
): Promise<{ resolution: "staff_suspension_requested" }> {
  requireRole(scope, FRAUD_ACTORS);
  const note = cleanNote(input.note, false);
  return onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    const { shopId, staffUserId } = flag;
    if (shopId === null || staffUserId === null)
      throw new AppError("VALIDATION", FRAUD_MESSAGES.noStaff);
    requireOpen(flag);
    // admin-scope: the flag's own shop and member, for the fit check
    const team = await readTeamRowForAdmin(scope, shopId, staffUserId, tx);
    if (!team) throw new AppError("VALIDATION", FRAUD_MESSAGES.notMember);
    if (team.role === "owner") throw new AppError("VALIDATION", FRAUD_MESSAGES.ownerStaff);
    if (!team.active) throw new AppError("VALIDATION", FRAUD_MESSAGES.memberLeft);
    await closeOpen(scope, tx, flag, {
      status: "confirmed",
      resolution: "staff_suspension_requested",
    });
    await writeOutbox(scope, tx, "fraud", "flag-staff-suspend", { flagId: flag.id });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.suspend_staff",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, ...(note === null ? {} : { note }) },
      ip: input.ip,
    });
    await requireStepUp(scope, input.sessionId, flag.id, "fraud-staff-suspend");
    return { resolution: "staff_suspension_requested" as const };
  });
}

/**
 * Contacts the flag's shop (M10): the message (plain text ≤ 500, control characters stripped) is kept on the flag, the
 * flag closes as `shop_contacted`, and the worker gives the shop's owners an in-app notice with it (push body
 * generic). Only the receipt number and this message reach the shop (DPIA §6.3).
 */
export async function contactFraudFlagShop(
  scope: AdminScope,
  input: { flagId: string; message: string } & Ip,
): Promise<{ resolution: "shop_contacted" }> {
  requireRole(scope, FRAUD_ACTORS);
  const message = cleanMessage(input.message);
  return onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    if (flag.shopId === null) throw new AppError("VALIDATION", FRAUD_MESSAGES.noShop);
    requireOpen(flag);
    await closeOpen(scope, tx, flag, {
      status: "confirmed",
      resolution: "shop_contacted",
      contactMessage: message,
    });
    await writeOutbox(scope, tx, "fraud", "flag-contact", { flagId: flag.id });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.contact_shop",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, messageLength: codePoints(message) },
      ip: input.ip,
    });
    return { resolution: "shop_contacted" as const };
  });
}

/**
 * Asks the worker to void the flagged game session (C-307): a game flag whose `sessionId` is a scored session of the
 * flag's own player. No claw-back (H3): see services/fraud-void.ts.
 */
export async function voidFraudFlagGameSession(
  scope: AdminScope,
  input: { flagId: string; note?: string | undefined } & Ip,
): Promise<{ resolution: "void_requested" }> {
  requireRole(scope, FRAUD_ACTORS);
  const note = cleanNote(input.note, false);
  return onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    const sessionId = sessionIdOf(flag);
    if (!GAME_RULES.has(flag.rule) || sessionId === null || flag.subjectUserId === null)
      throw new AppError("VALIDATION", FRAUD_MESSAGES.notGame);
    // admin-scope: the flag's own game session, for the fit check
    const session = await readGameSessionForAdmin(scope, sessionId, tx);
    if (session?.userId !== flag.subjectUserId || session.status !== "scored")
      throw new AppError("VALIDATION", FRAUD_MESSAGES.notGame);
    requireOpen(flag);
    await closeOpen(scope, tx, flag, { status: "confirmed", resolution: "void_requested" });
    await writeOutbox(scope, tx, "fraud", "game-void", { flagId: flag.id });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.void_game_session",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, ...(note === null ? {} : { note }) },
      ip: input.ip,
    });
    return { resolution: "void_requested" as const };
  });
}

/**
 * Retries a failed action (M8): back to the state the database recorded (`failed_resolution`) with a new job; a
 * reversal or staff suspension needs its step-up again. A message to the shop goes again as it was written, and the
 * flag's closing time stays, so the notice keeps its id and reaches the shop once.
 */
export async function retryFraudFlagAction(
  scope: AdminScope,
  input: { flagId: string; sessionId: string | undefined } & Ip,
): Promise<{ resolution: FraudFailableResolution }> {
  return onFlag(scope, FRAUD_ACTORS, input.flagId, async (tx, flag) => {
    const failed = flag.failedResolution;
    if (flag.resolution !== "action_failed" || failed === null || !(failed in RETRY_JOB))
      throw new AppError("VALIDATION", FRAUD_MESSAGES.notFailed);
    const resolution = failed as FraudFailableResolution;
    const moved = await resolveMonitorFlag(
      scope,
      flag.id,
      { status: flag.status, resolution: "action_failed" },
      { status: flag.status, resolution },
      tx,
    );
    if (!moved) throw new AppError("CONFLICT", FRAUD_MESSAGES.handled);
    await writeOutbox(scope, tx, "fraud", RETRY_JOB[resolution], { flagId: flag.id });
    await audit(tx, {
      actor: scope,
      action: "fraud_flag.retry",
      entity: "fraud_flag",
      entityId: flag.id,
      meta: { rule: flag.rule, resolution },
      ip: input.ip,
    });
    const purpose = RETRY_STEP_UP[resolution];
    if (purpose) await requireStepUp(scope, input.sessionId, flag.id, purpose);
    return { resolution };
  });
}
