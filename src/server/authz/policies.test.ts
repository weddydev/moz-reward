import { describe, expect, it } from "vitest";
import { adminRole, shopStaffRole } from "@/server/db/schema/core";
import { parseAdminAllowlist } from "@/server/security/admin-allowlist";
import {
  ADMIN_SESSION_MAX_MS,
  ALL_ADMIN_ROLES,
  ALL_SHOP_ROLES,
  type Principal,
  STAFF_SESSION_MAX_MS,
  decideAccountDeletion,
  decideAdminRole,
  decideCustomer,
  decideOwnSecurity,
  decideMarketCustomer,
  decideShopRole,
  decideStaffAwardLimit,
} from "./policies";

const NOW = new Date("2026-11-08T12:00:00Z");
const SHOP_A = "shop-a";
const SHOP_B = "shop-b";

const principal = (over: Partial<Principal> = {}): Principal => ({
  userId: "u1",
  mfaVerified: true,
  sessionCreatedAt: new Date(NOW.getTime() - 60_000),
  shopRoles: [],
  adminRole: null,
  hasPasskey: true,
  ...over,
});

describe("[P0-07] decideCustomer", () => {
  it("denies anonymous", () => {
    expect(decideCustomer(null)).toEqual({ ok: false, reason: "unauthenticated" });
  });
  it("allows any signed-in user (no MFA needed for customers)", () => {
    expect(decideCustomer(principal({ mfaVerified: false }))).toEqual({
      ok: true,
      value: { userId: "u1" },
    });
  });
});

describe("[P5-01] decideAccountDeletion (plan §2 [1])", () => {
  it("denies anonymous", () => {
    expect(decideAccountDeletion(null)).toEqual({ ok: false, reason: "unauthenticated" });
  });
  it("allows a customer account and hands the session's start and id to the service (fresh sign-in check)", () => {
    const createdAt = new Date(NOW.getTime() - 5 * 60_000);
    expect(
      decideAccountDeletion(
        principal({ mfaVerified: false, sessionCreatedAt: createdAt, sessionId: "s1" }),
      ),
    ).toEqual({ ok: true, value: { userId: "u1", sessionCreatedAt: createdAt, sessionId: "s1" } });
    expect(decideAccountDeletion(principal())).toMatchObject({
      ok: true,
      value: { sessionId: null },
    });
  });
  it("refuses staff of any shop and every admin role: support deletes business accounts", () => {
    for (const role of ALL_SHOP_ROLES) {
      expect(
        decideAccountDeletion(
          principal({ shopRoles: [{ shopId: SHOP_A, role, perAwardLimit: null }] }),
        ),
      ).toEqual({ ok: false, reason: "forbidden" });
    }
    for (const role of ALL_ADMIN_ROLES) {
      expect(decideAccountDeletion(principal({ adminRole: role }))).toEqual({
        ok: false,
        reason: "forbidden",
      });
    }
  });
});

describe("[P4-01] decideMarketCustomer (plan §7)", () => {
  it("denies anonymous", () => {
    expect(decideMarketCustomer(null)).toEqual({ ok: false, reason: "unauthenticated" });
  });
  it("allows a signed-in customer account (no MFA needed)", () => {
    expect(decideMarketCustomer(principal({ mfaVerified: false }))).toEqual({
      ok: true,
      value: { userId: "u1" },
    });
  });
  it("refuses an account with an active shop role or an admin role: staff and admins don't sell", () => {
    expect(
      decideMarketCustomer(
        principal({ shopRoles: [{ shopId: SHOP_A, role: "staff", perAwardLimit: null }] }),
      ),
    ).toEqual({ ok: false, reason: "forbidden" });
    expect(decideMarketCustomer(principal({ adminRole: "moderator" }))).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });
});

describe("[P0-07] decideShopRole", () => {
  const staffA = principal({ shopRoles: [{ shopId: SHOP_A, role: "staff", perAwardLimit: null }] });
  const ownerA = principal({ shopRoles: [{ shopId: SHOP_A, role: "owner", perAwardLimit: null }] });

  it("denies anonymous", () => {
    expect(decideShopRole(null, SHOP_A, ["staff"], NOW)).toMatchObject({
      reason: "unauthenticated",
    });
  });
  it("denies staff of another shop (cross-shop access)", () => {
    expect(decideShopRole(staffA, SHOP_B, ["owner", "staff"], NOW)).toMatchObject({
      reason: "forbidden",
    });
  });
  it("denies customers with no staff role", () => {
    expect(decideShopRole(principal(), SHOP_A, ["owner", "staff"], NOW)).toMatchObject({
      reason: "forbidden",
    });
  });
  it("denies staff on owner-only actions", () => {
    expect(decideShopRole(staffA, SHOP_A, ["owner"], NOW)).toMatchObject({ reason: "forbidden" });
  });
  it("denies admins who are not shop staff (admins use view-as-shop, read-only)", () => {
    expect(decideShopRole(principal({ adminRole: "owner" }), SHOP_A, ["owner"], NOW)).toMatchObject(
      {
        reason: "forbidden",
      },
    );
  });
  it("requires an MFA-verified session", () => {
    expect(decideShopRole({ ...ownerA, mfaVerified: false }, SHOP_A, ["owner"], NOW)).toMatchObject(
      {
        reason: "mfa_required",
      },
    );
  });
  it("expires staff sessions after 12 h", () => {
    const old = { ...ownerA, sessionCreatedAt: new Date(NOW.getTime() - STAFF_SESSION_MAX_MS - 1) };
    expect(decideShopRole(old, SHOP_A, ["owner"], NOW)).toMatchObject({
      reason: "session_expired",
    });
    const edge = { ...ownerA, sessionCreatedAt: new Date(NOW.getTime() - STAFF_SESSION_MAX_MS) };
    expect(decideShopRole(edge, SHOP_A, ["owner"], NOW).ok).toBe(true);
  });
  it("allows own-shop staff and owner with the matching role", () => {
    expect(decideShopRole(staffA, SHOP_A, ["owner", "staff"], NOW)).toEqual({
      ok: true,
      value: { userId: "u1", shopId: SHOP_A, role: "staff" },
    });
    expect(decideShopRole(ownerA, SHOP_A, ["owner"], NOW).ok).toBe(true);
  });
});

describe("[P5-07] decideOwnSecurity (passkey management)", () => {
  it("needs a staff or admin account with an MFA session; an owner without a passkey passes", () => {
    expect(decideOwnSecurity(null)).toMatchObject({ reason: "unauthenticated" });
    expect(decideOwnSecurity(principal({ sessionId: "s1" }))).toMatchObject({
      reason: "forbidden",
    });
    const owner = principal({ adminRole: "owner", hasPasskey: false, sessionId: "s1" });
    expect(decideOwnSecurity({ ...owner, mfaVerified: false })).toMatchObject({
      reason: "mfa_required",
    });
    expect(
      decideOwnSecurity({ ...owner, sessionId: undefined as unknown as string }),
    ).toMatchObject({
      reason: "session_expired",
    });
    expect(decideOwnSecurity(owner)).toEqual({
      ok: true,
      value: { userId: "u1", sessionId: "s1" },
    });
    const staff = principal({
      shopRoles: [{ shopId: SHOP_A, role: "staff", perAwardLimit: 200 }],
      sessionId: "s2",
    });
    expect(decideOwnSecurity(staff)).toMatchObject({ ok: true });
  });
});

describe("[P0-07] decideAdminRole", () => {
  it("denies anonymous and non-admins", () => {
    expect(decideAdminRole(null, ["owner"], NOW)).toMatchObject({ reason: "unauthenticated" });
    expect(
      decideAdminRole(
        principal({ shopRoles: [{ shopId: SHOP_A, role: "owner", perAwardLimit: null }] }),
        ["owner"],
        NOW,
      ),
    ).toMatchObject({ reason: "forbidden" });
  });
  it("denies admin roles not in the allow list", () => {
    expect(
      decideAdminRole(principal({ adminRole: "moderator" }), ["owner", "finance"], NOW),
    ).toMatchObject({
      reason: "forbidden",
    });
  });
  it("requires MFA and expires after 2 h", () => {
    const admin = principal({ adminRole: "support" });
    expect(decideAdminRole({ ...admin, mfaVerified: false }, ["support"], NOW)).toMatchObject({
      reason: "mfa_required",
    });
    const old = { ...admin, sessionCreatedAt: new Date(NOW.getTime() - ADMIN_SESSION_MAX_MS - 1) };
    expect(decideAdminRole(old, ["support"], NOW)).toMatchObject({ reason: "session_expired" });
  });
  describe("[P5-07] an admin owner needs a passkey (plan row 6, MED-10)", () => {
    it("an owner without a passkey is refused with passkey_required, after MFA and the session limit", () => {
      const owner = principal({ adminRole: "owner", hasPasskey: false });
      expect(decideAdminRole(owner, ["owner"], NOW)).toEqual({
        ok: false,
        reason: "passkey_required",
      });
      expect(decideAdminRole({ ...owner, mfaVerified: false }, ["owner"], NOW)).toMatchObject({
        reason: "mfa_required",
      });
      const old = {
        ...owner,
        sessionCreatedAt: new Date(NOW.getTime() - ADMIN_SESSION_MAX_MS - 1),
      };
      expect(decideAdminRole(old, ["owner"], NOW)).toMatchObject({ reason: "session_expired" });
      // Not the owner's role → plain forbidden: the rule never tells a non-owner route apart.
      expect(decideAdminRole(owner, ["support"], NOW)).toMatchObject({ reason: "forbidden" });
    });
    it("an owner with a passkey is allowed; other admin roles don't need one (decision 8)", () => {
      expect(
        decideAdminRole(principal({ adminRole: "owner", hasPasskey: true }), ["owner"], NOW),
      ).toEqual({ ok: true, value: { userId: "u1", role: "owner" } });
      for (const role of ["support", "moderator", "finance"] as const) {
        expect(
          decideAdminRole(principal({ adminRole: role, hasPasskey: false }), [role], NOW),
        ).toMatchObject({ ok: true });
      }
    });
    it("the demo admin owner's exemption (staging/local/test only, T-21) lets an owner without a passkey in, nothing else", () => {
      const demo = principal({ adminRole: "owner", hasPasskey: false, demoPasskeyExempt: true });
      expect(decideAdminRole(demo, ["owner"], NOW)).toEqual({
        ok: true,
        value: { userId: "u1", role: "owner" },
      });
      // MFA, the session limit and the role still apply.
      expect(decideAdminRole({ ...demo, mfaVerified: false }, ["owner"], NOW)).toMatchObject({
        reason: "mfa_required",
      });
      const old = { ...demo, sessionCreatedAt: new Date(NOW.getTime() - ADMIN_SESSION_MAX_MS - 1) };
      expect(decideAdminRole(old, ["owner"], NOW)).toMatchObject({ reason: "session_expired" });
      expect(decideAdminRole(demo, ["support"], NOW)).toMatchObject({ reason: "forbidden" });
      // Absent or false → the rule holds (fails closed).
      for (const flag of [false, undefined]) {
        const p = principal({ adminRole: "owner", hasPasskey: false });
        expect(
          decideAdminRole(
            flag === undefined ? p : { ...p, demoPasskeyExempt: flag },
            ["owner"],
            NOW,
          ),
        ).toEqual({ ok: false, reason: "passkey_required" });
      }
    });
  });
  describe("[P0-12] C-24 IP allowlist", () => {
    const parsed = parseAdminAllowlist("203.0.113.7,2001:db8:1::/48");
    if (!parsed.ok || !parsed.list) throw new Error("test allowlist");
    const allowlist = parsed.list;
    const admin = (clientIp?: string): Principal =>
      principal({ adminRole: "owner", ...(clientIp === undefined ? {} : { clientIp }) });

    it("allows a listed address (IPv4, mapped IPv4, IPv6 range)", () => {
      for (const ip of ["203.0.113.7", "::ffff:203.0.113.7", "2001:db8:1::5"])
        expect(decideAdminRole(admin(ip), ["owner"], NOW, allowlist), ip).toMatchObject({
          ok: true,
        });
    });
    it("denies every other address as forbidden, also when the address is missing or unreadable", () => {
      for (const ip of ["203.0.113.8", "2001:db8:2::5", "local", "unknown", "", undefined])
        expect(decideAdminRole(admin(ip), ["owner"], NOW, allowlist), String(ip)).toEqual({
          ok: false,
          reason: "forbidden",
        });
    });
    it("[P5-07] the demo admin owner's passkey exemption (T-21) never lifts the allowlist", () => {
      const demo = { ...admin("203.0.113.7"), hasPasskey: false, demoPasskeyExempt: true };
      expect(decideAdminRole(demo, ["owner"], NOW, allowlist)).toMatchObject({ ok: true });
      for (const ip of ["203.0.113.8", "2001:db8:2::5", ""])
        expect(decideAdminRole({ ...demo, clientIp: ip }, ["owner"], NOW, allowlist), ip).toEqual({
          ok: false,
          reason: "forbidden",
        });
    });
    it("an off-list admin is forbidden before MFA or session age are looked at (no redirect to enrol)", () => {
      const p = { ...admin("203.0.113.8"), mfaVerified: false, sessionCreatedAt: new Date(0) };
      expect(decideAdminRole(p, ["owner"], NOW, allowlist)).toEqual({
        ok: false,
        reason: "forbidden",
      });
    });
    it("a listed address still needs the role, MFA and a fresh session", () => {
      const p = admin("203.0.113.7");
      expect(decideAdminRole(p, ["finance"], NOW, allowlist)).toMatchObject({
        reason: "forbidden",
      });
      expect(
        decideAdminRole({ ...p, mfaVerified: false }, ["owner"], NOW, allowlist),
      ).toMatchObject({
        reason: "mfa_required",
      });
    });
    it("without a list the address is not looked at", () => {
      expect(decideAdminRole(admin(), ["owner"], NOW, null)).toMatchObject({ ok: true });
      expect(decideAdminRole(admin("local"), ["owner"], NOW)).toMatchObject({ ok: true });
    });
    it("the list never applies to shop roles or customers", () => {
      const staff = principal({
        clientIp: "203.0.113.8",
        shopRoles: [{ shopId: SHOP_A, role: "staff", perAwardLimit: null }],
      });
      expect(decideShopRole(staff, SHOP_A, ["staff"], NOW)).toMatchObject({ ok: true });
      expect(decideCustomer(staff)).toMatchObject({ ok: true });
    });
  });

  it("allows a matching admin role", () => {
    expect(decideAdminRole(principal({ adminRole: "finance" }), ["finance"], NOW)).toEqual({
      ok: true,
      value: { userId: "u1", role: "finance" },
    });
  });
});

describe("[P0-07] decideStaffAwardLimit (SECURITY §3: per-award limit enforced server-side)", () => {
  const staff = (perAwardLimit: number | null) =>
    principal({ shopRoles: [{ shopId: SHOP_A, role: "staff", perAwardLimit }] });

  it("allows staff up to and including their limit", () => {
    expect(decideStaffAwardLimit(staff(50), SHOP_A, 50, NOW)).toEqual({
      ok: true,
      value: { userId: "u1", shopId: SHOP_A, role: "staff" },
    });
    expect(decideStaffAwardLimit(staff(50), SHOP_A, 1, NOW).ok).toBe(true);
  });

  it("denies staff one point over their limit (owner approval needed)", () => {
    expect(decideStaffAwardLimit(staff(50), SHOP_A, 51, NOW)).toEqual({
      ok: false,
      reason: "over_limit",
    });
  });

  it("[P1-18] staff in two shops: each shop's award uses that shop's own limit", () => {
    const both = principal({
      shopRoles: [
        { shopId: SHOP_A, role: "staff", perAwardLimit: 500 },
        { shopId: SHOP_B, role: "staff", perAwardLimit: 50 },
      ],
    });
    expect(decideStaffAwardLimit(both, SHOP_B, 51, NOW)).toEqual({
      ok: false,
      reason: "over_limit",
    });
    expect(decideStaffAwardLimit(both, SHOP_A, 51, NOW).ok).toBe(true);
  });

  it("owners and staff without a limit set have no cap", () => {
    const owner = principal({ shopRoles: [{ shopId: SHOP_A, role: "owner", perAwardLimit: 5 }] });
    expect(decideStaffAwardLimit(owner, SHOP_A, 10_000, NOW).ok).toBe(true);
    expect(decideStaffAwardLimit(staff(null), SHOP_A, 10_000, NOW).ok).toBe(true);
  });

  it("keeps every shop-role rule: anonymous, other shop, no MFA, stale session", () => {
    expect(decideStaffAwardLimit(null, SHOP_A, 1, NOW)).toMatchObject({
      reason: "unauthenticated",
    });
    expect(decideStaffAwardLimit(staff(50), SHOP_B, 1, NOW)).toMatchObject({ reason: "forbidden" });
    expect(
      decideStaffAwardLimit({ ...staff(50), mfaVerified: false }, SHOP_A, 1, NOW),
    ).toMatchObject({ reason: "mfa_required" });
    const old = {
      ...staff(50),
      sessionCreatedAt: new Date(NOW.getTime() - STAFF_SESSION_MAX_MS - 1),
    };
    expect(decideStaffAwardLimit(old, SHOP_A, 1, NOW)).toMatchObject({ reason: "session_expired" });
  });

  it("refuses amounts that are not a positive whole number of points", () => {
    for (const points of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(decideStaffAwardLimit(staff(null), SHOP_A, points, NOW), String(points)).toMatchObject(
        {
          reason: "forbidden",
        },
      );
    }
  });
});

describe("[P1-18] role lists (mutation survivors, C-17)", () => {
  it("[P1-18] 'any admin' and 'any shop role' are exactly the database's roles", () => {
    expect([...ALL_ADMIN_ROLES].sort()).toEqual([...adminRole.enumValues].sort());
    expect([...ALL_SHOP_ROLES].sort()).toEqual([...shopStaffRole.enumValues].sort());
  });
});
