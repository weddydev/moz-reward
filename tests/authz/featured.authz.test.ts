import { eq } from "drizzle-orm";
import { afterAll, vi } from "vitest";
import { newId } from "@/lib/id";
import { londonDate } from "@/lib/time";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { featuredSlots, shops } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { readFeaturedPage } from "@/server/services/featured-slots";
import { authzMatrix, type World } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  cancelFeaturedSlotAction,
  createFeaturedSlotAction,
  editFeaturedSlotAction,
  recordFeaturedPaymentAction,
} = await import("@/features/admin/featured/actions");

/**
 * P3-13 (PRODUCT §16): Featured slots are the admin owner's and finance's. Support, moderators, every shop role (the
 * own shop's owner trying to feature it included), customers, anonymous callers and an admin without an MFA session
 * are refused. Allowed calls reach the service: a booking of shop A (booked, or CONFLICT once another allowed admin
 * holds its window, or VALIDATION), a random slot id (NOT_FOUND). What allowed calls do:
 * tests/integration/featured-slots.test.ts.
 */
const TEAM = ["admin_owner", "admin_finance"] as const;

const HOUR = 3_600_000;
// A window a week ahead: inside every booking rule (≥ 1 h, ≤ 92 days, starts within a year).
const window = () => {
  const start = Math.ceil((Date.now() + 7 * 24 * HOUR) / HOUR) * HOUR;
  return {
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + 2 * HOUR).toISOString(),
  };
};

async function shopCodeOf(w: World): Promise<string> {
  const [row] = await db()
    .select({ code: shops.shopCode })
    .from(shops)
    .where(eq(shops.id, w.shopA.id));
  if (!row) throw new Error("no shop A");
  return row.code;
}

afterAll(async () => {
  await db().delete(featuredSlots);
});

/** The page read behind the admin gate the page uses (any admin role), as an action-shaped result. */
async function adminService(run: (scope: AdminScope) => Promise<unknown>) {
  try {
    const scope = await requireAdminRole(
      ["owner", "support", "moderator", "finance"],
      await currentPrincipal(),
    );
    return { ok: true as const, data: await run(scope) };
  } catch (err) {
    if (isAppError(err))
      return { ok: false as const, error: { code: err.code, message: err.message } };
    throw err;
  }
}

authzMatrix("createFeaturedSlotAction", {
  allow: TEAM,
  allowCodes: ["CONFLICT", "VALIDATION"],
  run: async (w) =>
    createFeaturedSlotAction({ shopCode: await shopCodeOf(w), ...window(), requestId: newId() }),
});

authzMatrix("editFeaturedSlotAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => editFeaturedSlotAction({ slotId: newId(), ...window() }),
});

authzMatrix("cancelFeaturedSlotAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () => cancelFeaturedSlotAction({ slotId: newId() }),
});

authzMatrix("recordFeaturedPaymentAction", {
  allow: TEAM,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    recordFeaturedPaymentAction({
      slotId: newId(),
      payment: {
        amountPence: 4900,
        method: "bank_transfer",
        reference: "FEATURE",
        paidOn: londonDate(new Date()),
      },
    }),
});

authzMatrix("service readFeaturedPage (Featured slots page)", {
  allow: TEAM,
  run: () => adminService((scope) => readFeaturedPage(scope)),
});
