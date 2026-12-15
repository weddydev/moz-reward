import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/me/wallet-snapshot/route";
import type { WalletSnapshot } from "@/lib/wallet-snapshot";
import type { ActionResult } from "@/server/actionTemplate";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { limit, userKey } from "@/server/security/rate-limit";
import { cardOwnerTag } from "@/server/services/member-qr";
import { WALLET_SNAPSHOT_LIMITS } from "@/server/services/wallet-snapshot-route";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";
import { authzMatrix, type Role } from "./harness";

/** P5-02: the Wallet snapshot is any signed-in account's own (no customer profile → NOT_FOUND); anonymous → 401. */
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

const request = (): Request => new Request("http://localhost:3100/api/me/wallet-snapshot");

authzMatrix("GET /api/me/wallet-snapshot", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: async (): Promise<ActionResult<unknown>> => {
    const res = await GET(request());
    if (res.status === 200) {
      await res.body?.cancel();
      return { ok: true, data: null };
    }
    const body = (await res.json()) as { error: { code: never; message: string } };
    return { ok: false, error: body.error };
  },
});

async function customer() {
  const user = await makeUser();
  await makeCustomerProfile(user.id, { fullName: "Ana Pereira" });
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
  });
  return { userId: user.id, principal };
}

describe("[P5-02] the Wallet snapshot is the caller's own", () => {
  it("[P5-02] each customer gets their own current shops, tagged as theirs, and no name or id", async () => {
    const [ana, ben] = await Promise.all([customer(), customer()]);
    const [shopA, shopB, left] = await Promise.all([
      makeShop({ status: "active" }),
      makeShop({ status: "active" }),
      makeShop({ status: "active" }),
    ]);
    await makeMembership(ana.userId, shopA.id);
    await makeMembership(ben.userId, shopB.id);
    await makeMembership(ana.userId, left.id, { leftAt: new Date() });

    const res = await runAsPrincipal(ana.principal, () => GET(request()));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const text = await res.text();
    const body = JSON.parse(text) as WalletSnapshot;
    expect(body.shops.map((s) => s.name)).toEqual([shopA.name]);
    expect(body.totals.shops).toBe(1);
    expect(body.owner).toBe(cardOwnerTag(ana.userId));
    expect(body.owner).not.toBe(cardOwnerTag(ben.userId));
    for (const hidden of [ana.userId, shopA.id, "Ana", "Pereira"])
      expect(text).not.toContain(hidden);
  });

  it("[P5-02] a spent hourly limit answers 429 with Retry-After", async () => {
    const ana = await customer();
    const spec = { key: userKey("wallet-snapshot", ana.userId), ...WALLET_SNAPSHOT_LIMITS.user };
    for (let i = 0; i < spec.max; i++) await limit({ ...spec, onError: "closed" });
    const res = await runAsPrincipal(ana.principal, () => GET(request()));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
