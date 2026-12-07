import { and, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/email/weekly-unsubscribe/route";
import { weeklyUnsubscribeAction } from "@/features/email-unsubscribe/actions";
import type { ActionResult } from "@/server/actionTemplate";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, shops } from "@/server/db/schema";
import { env } from "@/server/env";
import { mintUnsubscribeToken } from "@/server/security/unsubscribe-token";
import { authzMatrix, ROLES, world, type World } from "./harness";

/**
 * The weekly owner email's one-click unsubscribe (plan `docs/plans/weekly-unsubscribe.md` §8). The signed token is the
 * only authority: every role, signed in or not, gets the same answer for the same token, and the write is always made
 * as the token's owner, never as the caller. The POST route and the page's action use different shops (A and B), so
 * neither matrix reaches the per-shop limit (20 an hour) with its 15 roles.
 */

const PATH = "/api/email/weekly-unsubscribe";

const ownerOf = (w: World, shop: "A" | "B"): string => {
  const p = w.principals[shop === "A" ? "owner_own_shop" : "owner_other_shop"];
  if (!p) throw new Error("world without owners");
  return p.userId;
};
const tokenFor = (w: World, shop: "A" | "B"): string =>
  mintUnsubscribeToken({
    shopId: shop === "A" ? w.shopA.id : w.shopB.id,
    userId: ownerOf(w, shop),
  });

const oneClick = (token: string | null): Request =>
  new Request(`${env().APP_URL}${PATH}${token === null ? "" : `?token=${token}`}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  });

/** 200 → allowed; 400 → "invalid" (NOT_FOUND here); 303 (GET) → allowed. */
function routeResult(res: Response): ActionResult<unknown> {
  if (res.status === 200 || res.status === 303) return { ok: true, data: null };
  if (res.status === 400) return { ok: false, error: { code: "NOT_FOUND", message: "" } };
  return { ok: false, error: { code: "INTERNAL", message: String(res.status) } };
}

authzMatrix("POST /api/email/weekly-unsubscribe", {
  allow: [...ROLES],
  run: async (w) => routeResult(await POST(oneClick(tokenFor(w, "A")))),
});

authzMatrix("GET /api/email/weekly-unsubscribe", {
  allow: [...ROLES],
  run: async (w) =>
    routeResult(GET(new Request(`${env().APP_URL}${PATH}?token=${tokenFor(w, "A")}`))),
});

authzMatrix("weeklyUnsubscribeAction", {
  allow: [...ROLES],
  run: (w) => weeklyUnsubscribeAction({ token: tokenFor(w, "B") }),
});

describe("[P3-12] weekly unsubscribe: a session never stands in for the token", () => {
  it("[P3-12] the owner of shop A, signed in, with no token or a bad one: 400 / NOT_FOUND, nothing written", async () => {
    const w = await world();
    const ownerA = w.principals.owner_own_shop;
    const before = await db()
      .select({ on: shops.weeklyEmail })
      .from(shops)
      .where(eq(shops.id, w.shopA.id));
    for (const token of [null, "v1.bad"]) {
      const res = await runAsPrincipal(ownerA, () => POST(oneClick(token)));
      expect(res.status).toBe(400);
    }
    const action = await runAsPrincipal(ownerA, () => weeklyUnsubscribeAction({ token: "v1.bad" }));
    expect(action.ok ? null : action.error.code).toBe("NOT_FOUND");
    const after = await db()
      .select({ on: shops.weeklyEmail })
      .from(shops)
      .where(eq(shops.id, w.shopA.id));
    expect(after).toEqual(before);
  });

  it("[P3-12] shop B's owner pressing shop A's token acts as A's owner: the audit names A's owner, never the caller", async () => {
    const w = await world();
    await db().update(shops).set({ weeklyEmail: true }).where(eq(shops.id, w.shopA.id));
    const result = await runAsPrincipal(w.principals.owner_other_shop, () =>
      weeklyUnsubscribeAction({ token: tokenFor(w, "A") }),
    );
    expect(result.ok).toBe(true);
    const [entry] = await db()
      .select({ actorId: auditLogs.actorId, meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.entityId, w.shopA.id),
          eq(auditLogs.action, "shop.settings.notifications"),
        ),
      )
      .orderBy(desc(auditLogs.at))
      .limit(1);
    expect(entry?.actorId).toBe(ownerOf(w, "A"));
    expect(entry?.actorId).not.toBe(ownerOf(w, "B"));
    expect(entry?.meta).toEqual({ weeklySummary: false, via: "one-click" });
  });
});
