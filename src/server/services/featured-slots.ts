import "server-only";
import { paidOnProblem, shownCurrencyProblem } from "@/lib/billing";
import { normaliseShopCode } from "@/lib/codes";
import {
  FEATURED_LIMITS,
  FEATURED_MESSAGES,
  peakOverlap,
  SLOT_CANCEL_INPUT,
  SLOT_CREATE_INPUT,
  SLOT_EDIT_INPUT,
  SLOT_PAYMENT_INPUT,
  type SlotCreateInput,
  type SlotEditInput,
  slotPhase,
  type SlotPaymentInput,
  slotWindowProblem,
  type WindowProblem,
} from "@/lib/featured-slots";
import { currencyOf } from "@/lib/money";
import { planAllows, type ShopStatus } from "@/lib/plan-state";
import { londonDate } from "@/lib/time";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, validationError } from "@/server/errors";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  cancelSlotRow,
  insertSlot,
  listSlots,
  lockSlot,
  lockSlots,
  overlappingSlots,
  setSlotPayment,
  type SlotRow,
  slotByRequest,
  slotShopByCode,
  slotShopById,
  type SlotShop,
  updateSlotWindow,
} from "@/server/repos/featured-slots";
import { audit } from "./audit";
import { effectiveStatusOf } from "./plan-guard";

/**
 * Featured slots (P3-13, PRODUCT §10, §15, §16; COMPLIANCE §6): admin owner and finance book a shop's slot, move or
 * cancel it and record its payment by hand. Every write runs in one READ COMMITTED transaction that takes the slots
 * lock first, checks the window, the shop's effective plan state (C-142: never restricted, suspended or closed) and
 * the max-3-per-country / one-per-shop rules, writes, and audits. The guard trigger (0091, 0162) repeats the rules under the same lock,
 * so two admins booking the 4th slot at once can't both succeed. Callers drop the feed cache after commit.
 */

export const FEATURED_TEAM: readonly AdminRole[] = ["owner", "finance"];

function requireTeam(scope: AdminScope): void {
  if (!FEATURED_TEAM.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const STATE_WORDS: Partial<Record<ShopStatus, string>> = {
  pending: "not activated yet",
  restricted: "restricted (its plan has lapsed)",
  suspended: "suspended",
  closed: "closed",
};

function windowError(problem: NonNullable<WindowProblem>): AppError {
  return new AppError("VALIDATION", problem.message, { [problem.field]: [problem.message] });
}

/**
 * The admin's words for what the guard trigger refused, or null for any other error. The service checks the same
 * rules first under the same lock, so this is the wall's answer if they ever drift (exported for its test).
 */
export function guardError(err: unknown): AppError | null {
  const { code, constraint } = pgError(err);
  if (code !== PG.CHECK_VIOLATION) return null;
  if (constraint === "featured_slots_max")
    return new AppError("CONFLICT", FEATURED_MESSAGES.full());
  if (constraint === "featured_slots_shop_overlap")
    return new AppError("CONFLICT", FEATURED_MESSAGES.shopOverlap);
  if (constraint === "featured_slots_shop_state")
    return new AppError("VALIDATION", FEATURED_MESSAGES.notAllowed("not active"));
  return null;
}

/** The same rules as the guard, checked first under its lock so the admin reads why. */
async function assertRoom(
  scope: AdminScope,
  tx: Transaction,
  v: {
    shop: Pick<SlotShop, "id" | "country">;
    startsAt: Date;
    endsAt: Date;
    exceptId?: string;
  },
): Promise<void> {
  const others = await overlappingSlots(scope, tx, { ...v, country: v.shop.country });
  if (others.some((o) => o.shopId === v.shop.id))
    throw new AppError("CONFLICT", FEATURED_MESSAGES.shopOverlap);
  if (peakOverlap(others, v) >= FEATURED_LIMITS.maxConcurrent)
    throw new AppError("CONFLICT", FEATURED_MESSAGES.full(v.shop.country));
}

function assertFeaturable(gate: Parameters<typeof effectiveStatusOf>[0], now: Date): void {
  const status = effectiveStatusOf(gate, now);
  if (!planAllows("featured", status))
    throw new AppError("VALIDATION", FEATURED_MESSAGES.notAllowed(STATE_WORDS[status] ?? status));
}

async function withGuardWords<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw guardError(err) ?? err;
  }
}

export type CreatedSlot = { slotId: string; shopCode: string };

/** Books a slot. A retry of the same form (its request id) answers with the slot already booked. */
// admin-scope: the audited booking of one slot (owner/finance), not a listing.
export async function createSlot(
  scope: AdminScope,
  raw: SlotCreateInput,
  ip: string,
  now: Date = new Date(),
): Promise<CreatedSlot> {
  requireTeam(scope);
  const parsed = SLOT_CREATE_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;
  const code = normaliseShopCode(input.shopCode);
  if (!code)
    throw new AppError("VALIDATION", FEATURED_MESSAGES.noShop, {
      shopCode: [FEATURED_MESSAGES.noShop],
    });
  const earlier = await slotByRequest(scope, input.requestId);
  if (earlier) return { slotId: earlier.id, shopCode: earlier.shopCode };
  const problem = slotWindowProblem(input, now);
  if (problem) throw windowError(problem);

  return withGuardWords(() =>
    transaction(scope, async (tx) => {
      await lockSlots(scope, tx);
      // A twin of this form (a double submit) that took the lock first has committed by now: answer with its slot.
      const twin = await slotByRequest(scope, input.requestId, tx);
      if (twin) return { slotId: twin.id, shopCode: twin.shopCode };
      const shop = await slotShopByCode(scope, tx, code);
      if (!shop)
        throw new AppError("VALIDATION", FEATURED_MESSAGES.noShop, {
          shopCode: [FEATURED_MESSAGES.noShop],
        });
      assertFeaturable(shop.gate, now);
      await assertRoom(scope, tx, { shop, ...input });
      const slotId = await insertSlot(scope, tx, {
        shopId: shop.id,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        requestId: input.requestId,
      });
      await audit(tx, {
        actor: scope,
        action: "featured_slot.create",
        entity: "featured_slot",
        entityId: slotId,
        meta: {
          shopId: shop.id,
          startsAt: input.startsAt.toISOString(),
          endsAt: input.endsAt.toISOString(),
        },
        ip,
      });
      return { slotId, shopCode: shop.shopCode };
    }),
  );
}

/** The slot, or why it can't change any more. */
async function changeableSlot(
  scope: AdminScope,
  tx: Transaction,
  slotId: string,
  now: Date,
): Promise<SlotRow> {
  const slot = await lockSlot(scope, tx, slotId);
  if (!slot) throw new AppError("NOT_FOUND");
  const phase = slotPhase(slot, now);
  if (phase === "cancelled") throw new AppError("CONFLICT", FEATURED_MESSAGES.cancelled);
  if (phase === "ended") throw new AppError("CONFLICT", FEATURED_MESSAGES.ended);
  return slot;
}

/** Moves a slot: an upcoming one freely (same rules as booking), a running one by its end only. */
// admin-scope: the audited move of one slot (owner/finance), not a listing.
export async function editSlot(
  scope: AdminScope,
  raw: SlotEditInput,
  ip: string,
  now: Date = new Date(),
): Promise<void> {
  requireTeam(scope);
  const parsed = SLOT_EDIT_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;
  await withGuardWords(() =>
    transaction(scope, async (tx) => {
      await lockSlots(scope, tx);
      const slot = await changeableSlot(scope, tx, input.slotId, now);
      const started = slotPhase(slot, now) === "running" ? { startsAt: slot.startsAt } : undefined;
      const problem = slotWindowProblem(input, now, started ? { started } : {});
      if (problem) throw windowError(problem);
      if (
        input.startsAt.getTime() === slot.startsAt.getTime() &&
        input.endsAt.getTime() === slot.endsAt.getTime()
      )
        return;
      const shop = await slotShopById(scope, tx, slot.shopId);
      if (!shop) throw new AppError("NOT_FOUND");
      assertFeaturable(shop.gate, now);
      await assertRoom(scope, tx, {
        shop,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        exceptId: slot.id,
      });
      await updateSlotWindow(scope, tx, { id: slot.id, ...input });
      await audit(tx, {
        actor: scope,
        action: "featured_slot.update",
        entity: "featured_slot",
        entityId: slot.id,
        meta: {
          shopId: slot.shopId,
          from: { startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() },
          to: { startsAt: input.startsAt.toISOString(), endsAt: input.endsAt.toISOString() },
        },
        ip,
      });
    }),
  );
}

/** Cancels an upcoming or running slot (it leaves the feed at once and frees its room). */
// admin-scope: the audited cancel of one slot (owner/finance), not a listing.
export async function cancelSlot(
  scope: AdminScope,
  raw: { slotId: string },
  ip: string,
  now: Date = new Date(),
): Promise<void> {
  requireTeam(scope);
  const parsed = SLOT_CANCEL_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  await transaction(scope, async (tx) => {
    const slot = await changeableSlot(scope, tx, parsed.data.slotId, now);
    await cancelSlotRow(scope, tx, { id: slot.id, now });
    await audit(tx, {
      actor: scope,
      action: "featured_slot.cancel",
      entity: "featured_slot",
      entityId: slot.id,
      meta: {
        shopId: slot.shopId,
        startsAt: slot.startsAt.toISOString(),
        endsAt: slot.endsAt.toISOString(),
        wasRunning: slotPhase(slot, now) === "running",
        paid: slot.amountPence !== null,
      },
      ip,
    });
  });
}

export const PAYMENT_MESSAGES = {
  already: "A payment is already recorded for this slot.",
} as const;

/** Records a slot's payment by hand, once (an ended slot too: the money may come later; never a cancelled one). */
// admin-scope: the audited payment record of one slot (owner/finance), not a listing.
export async function recordSlotPayment(
  scope: AdminScope,
  raw: SlotPaymentInput,
  ip: string,
  now: Date = new Date(),
): Promise<void> {
  requireTeam(scope);
  const parsed = SLOT_PAYMENT_INPUT.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const { slotId, payment } = parsed.data;
  const paidProblem = paidOnProblem(payment.paidOn, londonDate(now));
  if (paidProblem) throw new AppError("VALIDATION", paidProblem, { paidOn: [paidProblem] });
  await transaction(scope, async (tx) => {
    const slot = await lockSlot(scope, tx, slotId);
    if (!slot) throw new AppError("NOT_FOUND");
    if (slot.cancelledAt) throw new AppError("CONFLICT", FEATURED_MESSAGES.cancelled);
    if (slot.amountPence !== null) throw new AppError("CONFLICT", PAYMENT_MESSAGES.already);
    const currency = currencyOf(slot.country);
    const shownProblem = shownCurrencyProblem(payment.shownCurrency, currency);
    if (shownProblem) throw new AppError("VALIDATION", shownProblem);
    await setSlotPayment(scope, tx, {
      id: slot.id,
      amountPence: payment.amountPence,
      currency,
      method: payment.method,
      reference: payment.reference,
      paidOn: payment.paidOn,
      now,
    });
    await audit(tx, {
      actor: scope,
      action: "featured_slot.payment",
      entity: "featured_slot",
      entityId: slot.id,
      meta: {
        shopId: slot.shopId,
        amountPence: payment.amountPence,
        currency,
        method: payment.method,
        paidOn: payment.paidOn,
        hasReference: payment.reference !== null,
      },
      ip,
    });
  });
}

/** The page: running and upcoming slots (cancelled ones too), then the latest ended ones. One audited read. */
export function readFeaturedPage(
  scope: AdminScope,
  now: Date = new Date(),
): Promise<{ current: SlotRow[]; ended: SlotRow[] }> {
  requireTeam(scope);
  return adminRead(scope, { entity: "featured_slot", reason: "featured.page" }, (tx) =>
    listSlots(scope, tx, { now, currentLimit: 200, endedLimit: 20 }),
  );
}
