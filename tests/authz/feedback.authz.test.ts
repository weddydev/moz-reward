import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { sendFeedbackAction } from "@/features/reviews/actions";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, memberships } from "@/server/db/schema";
import { makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";

/** P3-01. Any signed-in account sends feedback on its own current membership only. */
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

const body = (shopId: string) => ({
  shopId,
  stars: 1,
  chips: [],
  note: "",
  receiptId: null,
  idempotencyKey: newId(),
});

authzMatrix("sendFeedbackAction", {
  allow: SIGNED_IN,
  run: async (w) => {
    const caller = await currentPrincipal();
    if (caller)
      await db()
        .insert(memberships)
        .values({ userId: caller.userId, shopId: w.shopA.id })
        .onConflictDoNothing();
    return sendFeedbackAction(body(w.shopA.id));
  },
});

it("[P3-01] another shop's member is refused, and a member can't be named in the input", async () => {
  const w = await world();
  const victim = await makeUser();
  const m = await makeMembership(victim.id, w.shopB.id);
  const call = (input: object) =>
    runAsPrincipal(w.principals.customer, () => sendFeedbackAction(input as never));
  expect(await call(body(w.shopB.id))).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(await call({ ...body(w.shopB.id), membershipId: m.id })).toMatchObject({
    ok: false,
    error: { code: "VALIDATION" },
  });
  expect(await db().select().from(feedback).where(eq(feedback.shopId, w.shopB.id))).toEqual([]);
});

it("[P3-02] whether AI help was used is stored; an entry queued before the field existed still sends", async () => {
  const w = await world();
  const user = w.principals.customer;
  const m = await makeMembership(user?.userId ?? "", w.shopB.id);
  const old = body(w.shopB.id);
  const withAi = { ...body(w.shopB.id), aiUsed: true };
  for (const input of [old, withAi])
    expect(await runAsPrincipal(user, () => sendFeedbackAction(input))).toMatchObject({ ok: true });
  const rows = await db().select().from(feedback).where(eq(feedback.membershipId, m.id));
  expect(Object.fromEntries(rows.map((r) => [r.idempotencyKey, r.aiUsed]))).toEqual({
    [old.idempotencyKey]: false,
    [withAi.idempotencyKey]: true,
  });
  await db().delete(memberships).where(eq(memberships.id, m.id));
});

it("[P3-01] a note over 500 characters, 0 or 6 stars and an unknown chip are refused on the server", async () => {
  const w = await world();
  for (const bad of [{ note: "x".repeat(501) }, { stars: 0 }, { stars: 6 }, { chips: ["free"] }])
    expect(
      await runAsPrincipal(w.principals.customer, () =>
        sendFeedbackAction({ ...body(w.shopA.id), ...bad }),
      ),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
});
