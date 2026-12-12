import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
  setNotificationCategoryAction,
  acceptShopMarketingAction,
  setShopMarketingAction,
} from "@/features/notifications/actions";
import { newId } from "@/lib/id";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { memberships, notifications } from "@/server/db/schema";
import { makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";

/**
 * P3-07 step C (security design MUSTs 14, 15): the inbox and its settings. Any signed-in account has an inbox and its
 * own preferences (staff and admins are customers too, PRODUCT §2); anonymous callers are denied. The user always comes
 * from the session: a matrix caller marking an id that isn't theirs gets NOT_FOUND (the policy let it through; nothing
 * changes), and a caller with no membership of shop A gets NOT_FOUND from the opt-in switch, so cross-shop writes fail.
 */
const SIGNED_IN: Role[] = [
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
];

authzMatrix("markNotificationReadAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => markNotificationReadAction({ id: newId() }),
});

authzMatrix("markAllNotificationsReadAction", {
  allow: SIGNED_IN,
  run: () => markAllNotificationsReadAction({}),
});

authzMatrix("setNotificationCategoryAction", {
  allow: SIGNED_IN,
  run: () => setNotificationCategoryAction({ category: "offers", enabled: false }),
});

authzMatrix("setShopMarketingAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: (w) => setShopMarketingAction({ shopId: w.shopA.id, optedIn: true }),
});

authzMatrix("acceptShopMarketingAction", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: (w) => acceptShopMarketingAction({ shopId: w.shopA.id }),
});

it("[P3-07] the one-tap Get offers (fix-qa-1212) acts on the caller's own membership only; an opt-out can't ride on it", async () => {
  const w = await world();
  const victim = await makeUser();
  const theirs = await makeMembership(victim.id, w.shopA.id, { marketingOptIn: false });
  const res = await runAsPrincipal(w.principals.customer, () =>
    acceptShopMarketingAction({ shopId: w.shopA.id }),
  );
  expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  const [row] = await db().select().from(memberships).where(eq(memberships.id, theirs.id));
  expect(row?.marketingOptIn).toBe(false);
  const extra = await runAsPrincipal(w.principals.customer, () =>
    acceptShopMarketingAction({ shopId: w.shopA.id, optedIn: false }),
  );
  expect(extra).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
});

it("[P3-07] another customer's notification can't be marked read, and a userId in the input is refused", async () => {
  const w = await world();
  const victim = await makeUser();
  const id = newId();
  await db()
    .insert(notifications)
    .values({
      id,
      userId: victim.id,
      shopId: w.shopA.id,
      type: "request_approved",
      category: "transactional",
      payload: {
        shopId: w.shopA.id,
        requestId: newId(),
        receiptId: newId(),
        receiptNumber: 1,
        gold: 10,
      },
      createdAt: new Date(),
    });
  const res = await runAsPrincipal(w.principals.customer, () => markNotificationReadAction({ id }));
  expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  const unknown = await runAsPrincipal(w.principals.customer, () =>
    markNotificationReadAction({ id: newId() }),
  );
  expect(unknown).toEqual(res);
  const extra = await runAsPrincipal(w.principals.customer, () =>
    markAllNotificationsReadAction({ userId: victim.id }),
  );
  expect(extra).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  const [row] = await db().select().from(notifications).where(eq(notifications.id, id));
  expect(row?.readAt).toBeNull();
});

it("[P3-07] the opt-in switch acts on the caller's own membership only: another member's row is untouched", async () => {
  const w = await world();
  const victim = await makeUser();
  const theirs = await makeMembership(victim.id, w.shopA.id, { marketingOptIn: false });
  const res = await runAsPrincipal(w.principals.customer, () =>
    setShopMarketingAction({ shopId: w.shopA.id, optedIn: true }),
  );
  expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  const [row] = await db().select().from(memberships).where(eq(memberships.id, theirs.id));
  expect(row?.marketingOptIn).toBe(false);
});
