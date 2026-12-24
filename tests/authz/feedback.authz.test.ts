import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { POST as reviewHelpRoute } from "@/app/api/me/review-help/route";
import { sendFeedbackAction } from "@/features/reviews/actions";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { customerProfiles, featureFlags, feedback, memberships } from "@/server/db/schema";
import { env } from "@/server/env";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeCustomerProfile, makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";
import { scanKeys } from "../support/redis-keys";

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

/** P3-02. The same accounts get review help, once the profile says 18+. */
beforeAll(async () => {
  await db().insert(featureFlags).values({ key: "ai_review_help", enabled: true, description: "" });
  // An earlier test file may have used up today's drafts.
  const old = await scanKeys(env().REDIS_URL, `${env().REDIS_KEY_PREFIX}review-help:*`);
  if (old.length > 0) await limiterRedis().del(...old);
});
async function draft(
  shopId: string,
  origin = new URL(env().APP_URL).origin,
): Promise<ActionResult<unknown>> {
  const res = await reviewHelpRoute(
    new Request("http://localhost:3100/api/me/review-help", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ shopId, stars: 1, chips: ["long-wait"], note: "" }),
    }),
  );
  const answer = (await res.json()) as { data: unknown } & ActionResult<unknown>;
  return res.ok ? { ok: true, data: answer.data } : answer;
}

/** An 18+ profile (the review-help age rule) and a membership of the shop, so only the rule under test can refuse. */
async function adultMemberOf(userId: string, shopId: string): Promise<void> {
  const has = await db().$count(customerProfiles, eq(customerProfiles.userId, userId));
  if (!has)
    await makeCustomerProfile(userId, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  await db().insert(memberships).values({ userId, shopId }).onConflictDoNothing();
}

authzMatrix("POST /api/me/review-help", {
  allow: SIGNED_IN,
  run: async (w) => {
    const caller = await currentPrincipal();
    if (caller) await adultMemberOf(caller.userId, w.shopA.id);
    return draft(w.shopA.id);
  },
});

it("[P3-02] AI help: another shop's member and another site's page are refused", async () => {
  const w = await world();
  // Run alone, the customer must still pass the age rule, or both refusals below would be the age rule's (P3-A close LOW).
  await adultMemberOf(w.principals.customer?.userId ?? "", w.shopA.id);
  expect(await runAsPrincipal(w.principals.customer, () => draft(w.shopA.id))).toMatchObject({
    ok: true,
  });
  expect(
    await runAsPrincipal(w.principals.customer, () => draft(w.shopA.id, "https://evil.example")),
  ).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(await runAsPrincipal(w.principals.customer, () => draft(w.shopB.id))).toMatchObject({
    ok: false,
    error: { code: "FORBIDDEN" },
  });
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

// P4-09: a well-formed chip id that isn't on the live list is dropped at send (services/feedback.ts); a malformed one
// or more than 20 is still refused here.
it("[P3-01] a note over 500 characters, 0 or 6 stars and a malformed chip are refused on the server", async () => {
  const w = await world();
  const many = Array.from({ length: 21 }, (_, i) => `chip-${String.fromCharCode(97 + i)}`);
  for (const bad of [
    { note: "x".repeat(501) },
    { stars: 0 },
    { stars: 6 },
    { chips: ["Free"] },
    { chips: ["<b>"] },
    { chips: many },
  ])
    expect(
      await runAsPrincipal(w.principals.customer, () =>
        sendFeedbackAction({ ...body(w.shopA.id), ...bad }),
      ),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
});
