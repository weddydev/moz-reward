import { GET as shareCard } from "@/app/api/me/share-cards/[kind]/[subject]/route";
import { newId } from "@/lib/id";
import type { ActionResult } from "@/server/actionTemplate";
import { authzMatrix, type Role } from "./harness";

/**
 * P3-12: share-card PNGs. The real route handler runs for each role with a reward id nobody owns (and a recap month
 * nobody has), so an allowed role reaches the scoped read and gets NOT_FOUND; a signed-out caller is stopped before
 * it. Whose card a caller may get (own → 200, another customer's → 404, a shop team's or an admin's view of someone
 * else's → 404) is proven with real rows in tests/integration/share-cards.test.ts.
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

async function asResult(res: Response): Promise<ActionResult<unknown>> {
  if (res.status === 200) {
    await res.body?.cancel();
    return { ok: true, data: null };
  }
  const body = (await res.json()) as { error: { code: never; message: string } };
  return { ok: false, error: body.error };
}

const get = (kind: string, subject: string): Promise<Response> =>
  shareCard(new Request(`http://localhost:3100/api/me/share-cards/${kind}/${subject}?size=story`), {
    params: Promise.resolve({ kind, subject }),
  });

authzMatrix("GET /api/me/share-cards/[kind]/[subject]", {
  // Any signed-in account gets cards of its own rewards and recaps only (the reads filter by the caller's user).
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: async () => {
    const reward = await asResult(await get("reward", newId()));
    if (!reward.ok && reward.error.code !== "NOT_FOUND") return reward;
    return asResult(await get("recap", "2026-11"));
  },
});
