import { vi } from "vitest";
import type { ActionResult } from "@/server/actionTemplate";
import { errorResult, isAppError } from "@/server/errors";
import { authzMatrix } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { GET: analyticsCsv } = await import("@/app/api/shops/[shopId]/analytics/route");
const { loadTopCustomers } = await import("@/server/services/analytics");

/**
 * P2-07: shop A's analytics CSV (aggregates only) is its active team's (owner and staff, with MFA), like the
 * Analytics page; the top customers table names people, so it is the owner's only (server check). The other
 * shop's team, customers and every admin role are refused. What allowed calls return:
 * tests/integration/analytics.test.ts.
 */
async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) return { ok: true, data: null };
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

authzMatrix("GET /api/shops/[shopId]/analytics", {
  allow: ["staff_own_shop", "owner_own_shop"],
  run: async (w) =>
    asResult(
      await analyticsCsv(
        new Request(`http://localhost:3100/api/shops/${w.shopA.id}/analytics?range=7`),
        {
          params: Promise.resolve({ shopId: w.shopA.id }),
        },
      ),
    ),
});

authzMatrix("loadTopCustomers (Analytics top customers)", {
  allow: ["owner_own_shop"],
  run: async (w) => {
    try {
      return { ok: true, data: await loadTopCustomers(w.shopA.id, 30, new Date()) };
    } catch (err) {
      if (isAppError(err)) return errorResult(err);
      throw err;
    }
  },
});
