import { describe, expect, it } from "vitest";
import type { AppErrorCode } from "@/server/errors";
import { allowCodesFor, matrixVerdict, ROLES, VIEWING_AS } from "./harness";

const fail = (code: AppErrorCode) => ({ ok: false as const, error: { code, message: "x" } });

describe("[P0-07] authz matrix self-test: the harness rejects wrong outcomes", () => {
  it("covers every role in SECURITY §3 plus the no-MFA and inactive cases", () => {
    expect(ROLES).toEqual(
      expect.arrayContaining([
        "anonymous",
        "customer",
        "staff_other_shop",
        "staff_own_shop",
        "owner_own_shop",
        "admin_owner",
        "admin_support",
        "admin_moderator",
        "admin_finance",
        "owner_own_shop_no_mfa",
        "staff_own_shop_inactive",
        "admin_owner_viewing",
        "admin_support_viewing",
      ]),
    );
  });

  it("[P2-12] a viewing column expects exactly what its admin role expects (C-120: a view allows nothing more)", () => {
    expect(VIEWING_AS).toEqual({
      admin_owner_viewing: "admin_owner",
      admin_support_viewing: "admin_support",
    });
  });

  it("allow: passes on success or a declared business outcome; fails on anything else", () => {
    expect(matrixVerdict("allow", { ok: true, data: 1 })).toBeNull();
    expect(matrixVerdict("allow", fail("NOT_FOUND"), ["NOT_FOUND"])).toBeNull();
    expect(matrixVerdict("allow", fail("NOT_FOUND"))).toMatch(/expected allow, got NOT_FOUND/);
    expect(matrixVerdict("allow", fail("VALIDATION"))).toMatch(/expected allow/); // malformed run input
    expect(matrixVerdict("allow", fail("FORBIDDEN"))).toMatch(/expected allow/);
    expect(matrixVerdict("allow", fail("LIMIT_REACHED"))).toMatch(/expected allow/);
    expect(matrixVerdict("allow", fail("INTERNAL"), ["NOT_FOUND"])).toMatch(/crashed/);
  });

  it("[P5-14] business codes named by role count for that role only; a list counts for all", () => {
    expect(allowCodesFor(undefined, "customer")).toEqual([]);
    expect(allowCodesFor(["CONFLICT"], "customer")).toEqual(["CONFLICT"]);
    const byRole = { staff_own_shop_inactive: ["CONFLICT"] } as const;
    expect(allowCodesFor(byRole, "staff_own_shop_inactive")).toEqual(["CONFLICT"]);
    expect(allowCodesFor(byRole, "customer")).toEqual([]);
  });

  it("deny: passes only on a policy denial, fails on success or any other error", () => {
    for (const code of [
      "UNAUTHENTICATED",
      "FORBIDDEN",
      "MFA_REQUIRED",
      "REAUTH_REQUIRED",
    ] as const) {
      expect(matrixVerdict("deny", fail(code)), code).toBeNull();
    }
    expect(matrixVerdict("deny", { ok: true, data: 1 })).toMatch(/succeeded/);
    expect(matrixVerdict("deny", fail("NOT_FOUND"))).toMatch(/policy denial/);
    expect(matrixVerdict("deny", fail("INTERNAL"))).toMatch(/policy denial/);
  });
});
