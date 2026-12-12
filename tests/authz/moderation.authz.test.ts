import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as moderationPhoto } from "@/app/api/admin/moderation/photo/route";
import {
  decideAppealAction,
  decideModerationAction,
  openOnSightAction,
} from "@/features/admin/moderation/actions";
import { appealAction } from "@/features/moderation/actions";
import { reportAction } from "@/features/moderation/report-action";
import { newId } from "@/lib/id";
import { TURNSTILE_BYPASS_TOKEN } from "@/lib/turnstile";
import type { ActionResult } from "@/server/actionTemplate";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, moderationReports } from "@/server/db/schema";
import {
  readAppealsPage,
  readItemPage,
  readQueueCounts,
  readQueuePage,
} from "@/server/services/moderation-queue";
import { makeMembership, makeUser } from "@/server/testing/factories";
import { adminServiceResult, authzMatrix, type Role, world } from "./harness";

/**
 * P4-04 step D (plan §5, §10; D6, D10, D11): the moderation actions. Reports: a listing or seller by a customer account
 * in the marketplace (staff and admin accounts refused, as for selling); an offer by any signed-in account as a
 * customer; feedback by the receiving shop's owner or staff only (cross-shop refused). Appeals: a marketplace customer
 * (the definer then answers NOT_FOUND for an action that isn't theirs). Decisions, appeal decisions and removal on
 * sight: admin Owner and Moderator only (Support and Finance refused; the definers refuse them again). The allowed
 * cases reach a business answer for a random target (NOT_FOUND); the flows are in tests/integration/moderation.test.ts.
 */

const MARKET_CUSTOMERS: Role[] = ["customer", "staff_own_shop_inactive"];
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
const OWN_SHOP_TEAM: Role[] = ["staff_own_shop", "owner_own_shop"];
const MODERATORS: Role[] = ["admin_owner", "admin_moderator"];

beforeAll(() => {
  vi.stubEnv("FLAG_MARKETPLACE", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const token = { turnstileToken: TURNSTILE_BYPASS_TOKEN };

authzMatrix("reportAction", {
  allow: MARKET_CUSTOMERS,
  allowCodes: ["NOT_FOUND"],
  run: () => reportAction({ kind: "listing", targetId: newId(), reason: "scam", ...token }),
});

authzMatrix("reportAction (seller)", {
  allow: MARKET_CUSTOMERS,
  allowCodes: ["NOT_FOUND"],
  run: () => reportAction({ kind: "seller", sellerCode: "zzzzzzzzzzzz", reason: "scam", ...token }),
});

authzMatrix("reportAction (offer)", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => reportAction({ kind: "offer", targetId: newId(), reason: "misleading", ...token }),
});

authzMatrix("reportAction (feedback)", {
  allow: OWN_SHOP_TEAM,
  allowCodes: ["NOT_FOUND"],
  run: (w) =>
    reportAction({
      kind: "feedback",
      targetId: newId(),
      shopId: w.shopA.id,
      reason: "abusive",
      ...token,
    }),
});

authzMatrix("appealAction", {
  allow: MARKET_CUSTOMERS,
  allowCodes: ["NOT_FOUND"],
  run: () => appealAction({ actionId: newId(), text: "Please look again." }),
});

// P4-10 (FOLLOWUPS P4-A close S6, OSA complaints duty): with the Market switched off a seller can still appeal a past
// decision; the account rule (a customer account in the marketplace sense) is unchanged.
describe("[P4-10] appealAction with the marketplace flag off", () => {
  beforeAll(() => {
    vi.stubEnv("FLAG_MARKETPLACE", "false");
  });
  afterAll(() => {
    vi.stubEnv("FLAG_MARKETPLACE", "true");
  });
  authzMatrix("appealAction (marketplace off)", {
    allow: MARKET_CUSTOMERS,
    allowCodes: ["NOT_FOUND"],
    run: () => appealAction({ actionId: newId(), text: "Please look again." }),
  });
});

authzMatrix("decideModerationAction", {
  allow: MODERATORS,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    decideModerationAction({
      itemId: newId(),
      action: "remove",
      reason: "Scam",
      expectedVersion: 1,
    }),
});

authzMatrix("decideAppealAction", {
  allow: MODERATORS,
  allowCodes: ["NOT_FOUND"],
  run: () => decideAppealAction({ appealId: newId(), grant: true }),
});

authzMatrix("openOnSightAction", {
  allow: MODERATORS,
  allowCodes: ["NOT_FOUND"],
  run: () => openOnSightAction({ ref: `/market/${newId()}` }),
});

// Step F (plan §4.2): the moderator's pages (behind the admin gate) and the photo route: Owner and Moderator only.
authzMatrix("service readQueuePage (moderation queue page)", {
  allow: MODERATORS,
  run: () =>
    adminServiceResult((scope) =>
      readQueuePage(scope, { status: "open", kind: null, breached: false, after: null }),
    ),
});

authzMatrix("service readItemPage (moderation item page)", {
  allow: MODERATORS,
  allowCodes: ["NOT_FOUND"],
  run: () => adminServiceResult((scope) => readItemPage(scope, newId())),
});

authzMatrix("service readAppealsPage (moderation appeals tab)", {
  allow: MODERATORS,
  run: () => adminServiceResult((scope) => readAppealsPage(scope, { status: "open", after: null })),
});

authzMatrix("service readQueueCounts (moderation live offers tab)", {
  allow: MODERATORS,
  run: () => adminServiceResult((scope) => readQueueCounts(scope)),
});

async function jsonResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

authzMatrix("GET /api/admin/moderation/photo", {
  allow: MODERATORS,
  allowCodes: ["NOT_FOUND"],
  run: async () =>
    jsonResult(
      await moderationPhoto(
        new Request(`http://localhost:3100/api/admin/moderation/photo?uploadId=${newId()}`),
      ),
    ),
});

it("[P4-04] a shop team reports only its own shop's feedback: another shop's note is refused and nothing is written", async () => {
  const w = await world();
  const author = await makeUser();
  const m = await makeMembership(author.id, w.shopB.id);
  const id = newId();
  await db().insert(feedback).values({
    id,
    shopId: w.shopB.id,
    membershipId: m.id,
    stars: 1,
    note: "Rude",
    idempotencyKey: newId(),
  });
  // Through its own shop's scope the other shop's feedback is not found (the definer reads only its shop's rows) …
  const own = await runAsPrincipal(w.principals.owner_own_shop, () =>
    reportAction({
      kind: "feedback",
      targetId: id,
      shopId: w.shopA.id,
      reason: "abusive",
      ...token,
    }),
  );
  expect(own).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  // … and naming the other shop is a policy denial.
  const cross = await runAsPrincipal(w.principals.owner_own_shop, () =>
    reportAction({
      kind: "feedback",
      targetId: id,
      shopId: w.shopB.id,
      reason: "abusive",
      ...token,
    }),
  );
  expect(cross).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(
    await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.reporterShopId, w.shopB.id)),
  ).toHaveLength(0);
});
