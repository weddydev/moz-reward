import { eq } from "drizzle-orm";
import { beforeAll, expect, it, vi } from "vitest";
import { POST as reviewHelpRoute } from "@/app/api/me/review-help/route";
import { sendFeedbackAction } from "@/features/reviews/actions";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import {
  contentSettings,
  customerProfiles,
  featureFlags,
  feedback,
  memberships,
} from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import { env } from "@/server/env";
import { limiterRedis } from "@/server/security/rate-limit";
import { makeCustomerProfile, makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, type Role, world } from "./harness";

vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return { ...actual, env: () => ({ ...actual.env(), AI_API_KEY: "fake" }) };
});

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

/** P3-02. The same accounts get AI help, once the profile says 18+. */
beforeAll(async () => {
  await db().insert(featureFlags).values({ key: "ai_review_help", enabled: true, description: "" });
  await db()
    .insert(contentSettings)
    .values({ key: "ai_daily_cap_pence", value: 200, description: "" });
  // An earlier test file may have reached the cap today.
  const old = await limiterRedis().keys(`${env().REDIS_KEY_PREFIX}ai:*`);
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

authzMatrix("POST /api/me/review-help", {
  allow: SIGNED_IN,
  run: async (w) => {
    const caller = await currentPrincipal();
    if (caller) {
      const adult = { isAdultConfirmed: true, adultConfirmedAt: new Date() };
      const { userId } = caller;
      const has = await db().$count(customerProfiles, eq(customerProfiles.userId, userId));
      if (!has) await makeCustomerProfile(userId, adult);
      await db().insert(memberships).values({ userId, shopId: w.shopA.id }).onConflictDoNothing();
    }
    return draft(w.shopA.id);
  },
});

it("[P3-02] AI help: another shop's member and another site's page are refused", async () => {
  const w = await world();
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

it("[P3-01] a note over 500 characters, 0 or 6 stars and an unknown chip are refused on the server", async () => {
  const w = await world();
  for (const bad of [{ note: "x".repeat(501) }, { stars: 0 }, { stars: 6 }, { chips: ["free"] }])
    expect(
      await runAsPrincipal(w.principals.customer, () =>
        sendFeedbackAction({ ...body(w.shopA.id), ...bad }),
      ),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
});
