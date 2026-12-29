import "server-only";
import { and, asc, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { ShopCode, ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import type { Currency } from "@/lib/money";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { featuredSlots, plans, shops } from "@/server/db/schema";
import type { PaymentMethod } from "@/server/db/schema/billing";
import { AppError } from "@/server/errors";
import { withScope } from "./_base";
import type { ShopPlanGate } from "./plan-states";

/**
 * Featured slots, admin side (P3-13, migration 0091; three places per country, 0162). Admin owner and finance only (RLS featured_slots_admin_*).
 * The page's list runs inside the service's `adminRead` (audited); writes run in the service's transaction, which
 * writes the audit row. The guard trigger is the wall for the max-3 and one-slot-per-shop rules and the shop state;
 * the service checks the same first, under the same lock, for the admin's words.
 */

export type SlotRow = {
  id: string;
  shopId: string;
  shopCode: ShopCode;
  shopName: string;
  shopStatus: string;
  country: CountryCode;
  startsAt: Date;
  endsAt: Date;
  cancelledAt: Date | null;
  amountPence: number | null;
  /** The recorded payment's currency; null = pounds (recorded before IC-5) or not paid. */
  paymentCurrency: Currency | null;
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  paidOn: string | null;
  createdAt: Date;
};

const SLOT_COLUMNS = {
  id: featuredSlots.id,
  shopId: featuredSlots.shopId,
  shopCode: shops.shopCode,
  shopName: shops.name,
  shopStatus: shops.status,
  country: shops.country,
  startsAt: featuredSlots.startsAt,
  endsAt: featuredSlots.endsAt,
  cancelledAt: featuredSlots.cancelledAt,
  amountPence: featuredSlots.amountPence,
  paymentCurrency: featuredSlots.paymentCurrency,
  paymentMethod: featuredSlots.paymentMethod,
  paymentReference: featuredSlots.paymentReference,
  paidOn: featuredSlots.paidOn,
  createdAt: featuredSlots.createdAt,
};

/**
 * The page's slots: every slot not yet ended (running and upcoming, cancelled included so the admin sees what was
 * cancelled), soonest first, then the latest ended ones. Call inside `adminRead`.
 */
// admin-scope: runs only inside readFeaturedPage's adminRead transaction (the audited page read).
export async function listSlots(
  scope: AdminScope,
  tx: Transaction,
  v: { now: Date; endedLimit: number; currentLimit: number },
): Promise<{ current: SlotRow[]; ended: SlotRow[] }> {
  const at = v.now.toISOString();
  const current = await withScope(
    scope,
    (q) =>
      q
        .select(SLOT_COLUMNS)
        .from(featuredSlots)
        .innerJoin(shops, eq(shops.id, featuredSlots.shopId))
        .where(gt(featuredSlots.endsAt, sql`${at}::timestamptz`))
        .orderBy(asc(featuredSlots.startsAt), asc(featuredSlots.id))
        .limit(v.currentLimit),
    tx,
  );
  const ended = await withScope(
    scope,
    (q) =>
      q
        .select(SLOT_COLUMNS)
        .from(featuredSlots)
        .innerJoin(shops, eq(shops.id, featuredSlots.shopId))
        .where(lte(featuredSlots.endsAt, sql`${at}::timestamptz`))
        .orderBy(desc(featuredSlots.endsAt), desc(featuredSlots.id))
        .limit(v.endedLimit),
    tx,
  );
  return { current, ended };
}

/** Bookers and movers queue on the same lock as the guard trigger, so the service's own check sees every commit. */
// admin-scope: the audited slot write's lock (one global key), not a read of shop rows.
export async function lockSlots(scope: AdminScope, tx: Transaction): Promise<void> {
  await withScope(
    scope,
    (q) => q.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('featured_slots', 0))`),
    tx,
  );
}

export type SlotShop = {
  id: string;
  shopCode: ShopCode;
  name: string;
  country: CountryCode;
  gate: ShopPlanGate;
};

/** The shop an admin typed the code of, with its plan gate (the service reads the effective status from it). */
// admin-scope: inside the audited slot write, reads only the one shop whose code the admin typed.
export async function slotShopByCode(
  scope: AdminScope,
  tx: Transaction,
  code: ShopCode,
): Promise<SlotShop | null> {
  return slotShopWhere(scope, tx, eq(shops.shopCode, code));
}

/** The same for the shop of a slot being moved. */
// admin-scope: inside the audited slot write, reads only the one shop of the slot being moved.
export async function slotShopById(
  scope: AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<SlotShop | null> {
  return slotShopWhere(scope, tx, eq(shops.id, shopId as ShopId));
}

// admin-scope: the one shop of an audited slot write (callers above), not a listing.
async function slotShopWhere(
  scope: AdminScope,
  tx: Transaction,
  where: ReturnType<typeof eq>,
): Promise<SlotShop | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: shops.id,
          shopCode: shops.shopCode,
          name: shops.name,
          country: shops.country,
          status: shops.status,
          closedAt: shops.closedAt,
          type: plans.type,
          expiresOn: plans.expiresOn,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
        .where(where)
        .limit(1),
    tx,
  );
  if (!row) return null;
  return {
    id: row.id,
    shopCode: row.shopCode,
    name: row.name,
    country: row.country,
    gate: {
      status: row.status,
      closedAt: row.closedAt,
      plan: row.type ? { type: row.type, expiresOn: row.expiresOn } : null,
    },
  };
}

/** The windows of every other slot in `country` that may share an instant with `[startsAt, endsAt)` (not cancelled). */
// admin-scope: the audited slot write's overlap check over one country's slots (no customer or shop data).
export async function overlappingSlots(
  scope: AdminScope,
  tx: Transaction,
  v: { country: CountryCode; startsAt: Date; endsAt: Date; exceptId?: string },
): Promise<{ id: string; shopId: string; startsAt: Date; endsAt: Date }[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select({
          id: featuredSlots.id,
          shopId: featuredSlots.shopId,
          startsAt: featuredSlots.startsAt,
          endsAt: featuredSlots.endsAt,
        })
        .from(featuredSlots)
        .innerJoin(shops, eq(shops.id, featuredSlots.shopId))
        .where(
          and(
            eq(shops.country, v.country),
            isNull(featuredSlots.cancelledAt),
            sql`${featuredSlots.startsAt} < ${v.endsAt.toISOString()}::timestamptz`,
            sql`${featuredSlots.endsAt} > ${v.startsAt.toISOString()}::timestamptz`,
            v.exceptId ? sql`${featuredSlots.id} <> ${v.exceptId}::uuid` : undefined,
          ),
        ),
    tx,
  );
}

/** One slot, locked for the write (a second admin's edit of it waits). */
// admin-scope: the one slot an audited write changes.
export async function lockSlot(
  scope: AdminScope,
  tx: Transaction,
  slotId: string,
): Promise<SlotRow | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(SLOT_COLUMNS)
        .from(featuredSlots)
        .innerJoin(shops, eq(shops.id, featuredSlots.shopId))
        .where(eq(featuredSlots.id, slotId))
        .for("update", { of: featuredSlots }),
    tx,
  );
  return row ?? null;
}

/** The slot an earlier submit of the same booking form made (a retry books once). */
// admin-scope: the audited booking's own earlier row, found by its request id.
export async function slotByRequest(
  scope: AdminScope,
  requestId: string,
  tx?: Transaction,
): Promise<{ id: string; shopCode: ShopCode } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ id: featuredSlots.id, shopCode: shops.shopCode })
        .from(featuredSlots)
        .innerJoin(shops, eq(shops.id, featuredSlots.shopId))
        .where(eq(featuredSlots.requestId, requestId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

// admin-scope: an audited admin write of a new slot row, not a read of other shops' rows.
export async function insertSlot(
  scope: AdminScope,
  tx: Transaction,
  v: { shopId: string; startsAt: Date; endsAt: Date; requestId: string },
): Promise<string> {
  // Raw SQL: the web's INSERT grant names only these columns (a drizzle insert lists every column, 0091).
  const result = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string }>(sql`
        INSERT INTO featured_slots (id, shop_id, starts_at, ends_at, request_id)
        VALUES (${newId()}::uuid, ${v.shopId}::uuid, ${v.startsAt.toISOString()}::timestamptz, ${v.endsAt.toISOString()}::timestamptz,
                ${v.requestId}::uuid)
        RETURNING id`),
    tx,
  );
  const [row] = [...result];
  if (!row) throw new AppError("FORBIDDEN");
  return row.id;
}

// admin-scope: an audited admin write of one slot's window.
export async function updateSlotWindow(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; startsAt: Date; endsAt: Date },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(featuredSlots)
        .set({ startsAt: v.startsAt, endsAt: v.endsAt })
        .where(and(eq(featuredSlots.id, v.id), isNull(featuredSlots.cancelledAt))),
    tx,
  );
}

// admin-scope: an audited admin cancel of one slot.
export async function cancelSlotRow(
  scope: AdminScope,
  tx: Transaction,
  v: { id: string; now: Date },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(featuredSlots)
        .set({ cancelledAt: v.now })
        .where(and(eq(featuredSlots.id, v.id), isNull(featuredSlots.cancelledAt))),
    tx,
  );
}

// admin-scope: an audited admin record of one slot's payment (once: the guard refuses a change).
export async function setSlotPayment(
  scope: AdminScope,
  tx: Transaction,
  v: {
    id: string;
    amountPence: number;
    currency: Currency;
    method: PaymentMethod;
    reference: string | null;
    paidOn: string;
    now: Date;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(featuredSlots)
        .set({
          amountPence: v.amountPence,
          paymentCurrency: v.currency,
          paymentMethod: v.method,
          paymentReference: v.reference,
          paidOn: v.paidOn,
          paymentRecordedAt: v.now,
        })
        .where(
          and(
            eq(featuredSlots.id, v.id),
            isNull(featuredSlots.amountPence),
            isNull(featuredSlots.cancelledAt),
          ),
        ),
    tx,
  );
}
