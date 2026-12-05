import "server-only";
import {
  type SendCheck,
  sendCheck,
  SUGGESTION_MESSAGES,
  type SuggestionDraft,
  type SuggestionKind,
  type SuggestionStatus,
  type WinbackThreshold,
} from "@/lib/suggestions";
import { addLondonDays } from "@/lib/time";
import type { ShopReadScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import {
  countOpenSuggestions,
  decideShopSuggestion,
  INBOX_ROWS_MAX,
  type InboxSuggestion,
  listInboxSuggestions,
  listShopSuggestions,
  lockShopSuggestion,
  readSuggestionMember,
  readSuggestionSettings,
  saveSuggestionSettings as saveSettingsRow,
  type ShopSuggestionSettings,
  type SuggestionRow,
} from "@/server/repos/suggestions";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";
import { sendPrivateOffer } from "./private-offers";

/**
 * The Suggestions inbox (P3-10; PRODUCT §10 "Owner chooses Send / Edit and send / Skip", §14). The team reads it;
 * only the owner decides (RLS and `suggestions_guard` repeat it). Send goes through P3-06's private-offer path, so the
 * offer is stored, its job re-checks consent at delivery, flags it for moderation if the member left feedback in the
 * last 14 days, and applies the per-shop cap. Before that, Send re-checks the member now: one who opted out, muted,
 * left or visited since gets nothing and the suggestion is closed unsent. Nothing here runs without the owner.
 */

const ownerOnly = (scope: ShopScope): void => {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN", SUGGESTION_MESSAGES.ownerOnly);
};

/** The inbox's open drafts (the team and an admin's view-as read; nobody else sees them). */
export function listOpenSuggestions(scope: ShopReadScope, limit = 100): Promise<SuggestionRow[]> {
  return listShopSuggestions(scope, { statuses: ["open"], limit });
}

/** Decided suggestions the page lists under the inbox (what was sent, skipped or closed unsent, and why). */
export const RECENT_DECISIONS = 10;

/** The Suggestions page (P3-10 step B): the open drafts, the latest decisions and the owner's settings. */
export async function loadSuggestionsInbox(scope: ShopReadScope): Promise<{
  open: InboxSuggestion[];
  recent: InboxSuggestion[];
  settings: ShopSuggestionSettings;
}> {
  const [open, recent, settings] = await Promise.all([
    listInboxSuggestions(scope, { decided: false, limit: INBOX_ROWS_MAX }),
    listInboxSuggestions(scope, { decided: true, limit: RECENT_DECISIONS }),
    readSuggestionSettings(scope, scope.shopId),
  ]);
  return { open, recent, settings };
}

/** Overview's preview: drafts waiting per kind, and the win-back threshold its text names. */
export async function loadSuggestionsPreview(
  scope: ShopReadScope,
): Promise<{ counts: Record<SuggestionKind, number>; winbackDays: WinbackThreshold }> {
  const [counts, { winbackDays }] = await Promise.all([
    countOpenSuggestions(scope),
    readSuggestionSettings(scope, scope.shopId),
  ]);
  return { counts, winbackDays };
}

export function readShopSuggestionSettings(scope: ShopReadScope): Promise<ShopSuggestionSettings> {
  return readSuggestionSettings(scope, scope.shopId);
}

/** What Send did: sent (with its private offer), or closed without sending, and why. */
export type SendOutcome =
  | { status: "sent"; offerId: string; message: string }
  | { status: Exclude<SendCheck, "send">; message: string };

const CLOSED_MESSAGE: Record<Exclude<SendCheck, "send">, string> = {
  not_sent: SUGGESTION_MESSAGES.notSent,
  expired: SUGGESTION_MESSAGES.expired,
  withdrawn: SUGGESTION_MESSAGES.withdrawn,
};

async function lockOpen(scope: ShopScope, id: string, tx: Transaction): Promise<SuggestionRow> {
  const row = await lockShopSuggestion(scope, id, tx);
  if (!row) throw new AppError("NOT_FOUND", SUGGESTION_MESSAGES.missing);
  if (row.status !== "open") throw new AppError("CONFLICT", SUGGESTION_MESSAGES.decided);
  return row;
}

/**
 * Send, or Edit and send (`edit` replaces the draft; the suggestion keeps what was sent). A restricted shop is refused
 * (`offer-create`) before anything changes.
 */
export async function sendSuggestion(
  scope: ShopScope,
  input: { suggestionId: string; edit: SuggestionDraft | null; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<SendOutcome> {
  ownerOnly(scope);
  await assertPlanAllows(scope, tx, "offer-create", now);
  const s = await lockOpen(scope, input.suggestionId, tx);
  const member = await readSuggestionMember(scope, s.membershipId, tx);
  const check: SendCheck = member ? sendCheck(s, member, now) : "withdrawn";
  if (check !== "send") {
    await decideShopSuggestion(scope, s.id, { status: check }, tx);
    await audit(tx, {
      actor: scope,
      action: "suggestion.closed",
      entity: "suggestion",
      entityId: s.id,
      meta: { kind: s.kind, outcome: check },
      ip: input.ip,
    });
    return { status: check, message: CLOSED_MESSAGE[check] };
  }
  const draft = input.edit ?? s.draft;
  const { offerId } = await sendPrivateOffer(
    scope,
    {
      title: draft.title,
      description: draft.description,
      terms: draft.terms,
      endsAt: addLondonDays(now, draft.validDays),
      ageRestricted: false,
      target: { membershipId: s.membershipId },
      ip: input.ip,
    },
    tx,
    now,
  );
  await decideShopSuggestion(scope, s.id, { status: "sent", offerId, draft }, tx);
  await audit(tx, {
    actor: scope,
    action: "suggestion.sent",
    entity: "suggestion",
    entityId: s.id,
    meta: { kind: s.kind, offerId, edited: input.edit !== null },
    ip: input.ip,
  });
  return { status: "sent", offerId, message: SUGGESTION_MESSAGES.sent };
}

/** Skip: final for the cycle (a birthday: that year; a win-back: 60 days). A read-only (restricted) dashboard can't. */
export async function skipSuggestion(
  scope: ShopScope,
  input: { suggestionId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ status: Extract<SuggestionStatus, "skipped">; message: string }> {
  ownerOnly(scope);
  await assertPlanAllows(scope, tx, "dashboard-edit", now);
  const s = await lockOpen(scope, input.suggestionId, tx);
  await decideShopSuggestion(scope, s.id, { status: "skipped" }, tx);
  await audit(tx, {
    actor: scope,
    action: "suggestion.skipped",
    entity: "suggestion",
    entityId: s.id,
    meta: { kind: s.kind },
    ip: input.ip,
  });
  return { status: "skipped", message: SUGGESTION_MESSAGES.skipped };
}

/**
 * The owner's settings: the win-back threshold (the next run uses it) and a template per kind (null: back to the
 * default). New drafts copy the template; drafts already in the inbox keep theirs.
 */
export async function saveSuggestionSettings(
  scope: ShopScope,
  input: {
    winbackDays: WinbackThreshold;
    templates: Record<SuggestionKind, SuggestionDraft | null>;
    ip: string;
  },
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ message: string }> {
  ownerOnly(scope);
  await assertPlanAllows(scope, tx, "dashboard-edit", now);
  await saveSettingsRow(scope, { winbackDays: input.winbackDays, templates: input.templates }, tx);
  await audit(tx, {
    actor: scope,
    action: "suggestion.settings_saved",
    entity: "shop",
    entityId: scope.shopId,
    meta: {
      winbackDays: input.winbackDays,
      birthdayTemplate: input.templates.birthday !== null,
      winbackTemplate: input.templates.winback !== null,
    },
    ip: input.ip,
  });
  return { message: SUGGESTION_MESSAGES.saved };
}
