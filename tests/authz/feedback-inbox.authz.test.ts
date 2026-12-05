import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { markFeedbackAlertsReadAction, replyToFeedbackAction } from "@/features/feedback/actions";
import { newId } from "@/lib/id";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, feedbackReplies } from "@/server/db/schema";
import { makeCustomerProfile, makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, world } from "./harness";

/** P3-03. The shop's own team replies; which feedback it may name is proven in feedback-inbox.test.ts. */
authzMatrix("replyToFeedbackAction", {
  // A random id: an allowed role reaches the scoped lookup and gets NOT_FOUND.
  allow: ["staff_own_shop", "owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => replyToFeedbackAction({ shopId: w.shopA.id, feedbackId: newId(), body: "Thank you" }),
});

authzMatrix("markFeedbackAlertsReadAction", {
  allow: ["staff_own_shop", "owner_own_shop"],
  run: (w) => markFeedbackAlertsReadAction({ shopId: w.shopA.id }),
});

it("[P3-03] shop B's owner can't reply to shop A's feedback, naming either shop", async () => {
  const w = await world();
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  const m = await makeMembership(u.id, w.shopA.id);
  const id = newId();
  await db()
    .insert(feedback)
    .values({ id, shopId: w.shopA.id, membershipId: m.id, stars: 1, idempotencyKey: newId() });
  const reply = (shopId: string, body = "Hello") =>
    runAsPrincipal(w.principals.owner_other_shop, () =>
      replyToFeedbackAction({ shopId, feedbackId: id, body }),
    );
  expect(await reply(w.shopA.id)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(await reply(w.shopB.id)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  for (const body of ["   ", "x".repeat(501)])
    expect(await reply(w.shopB.id, body)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
  expect(
    await db().select().from(feedbackReplies).where(eq(feedbackReplies.feedbackId, id)),
  ).toEqual([]);
});
