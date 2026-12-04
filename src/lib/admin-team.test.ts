import { describe, expect, it } from "vitest";
import {
  ADMIN_INVITE_HOURS,
  ADMIN_TEAM_ROLES,
  adminRolePhrase,
  adminTeamStepUp,
} from "./admin-team";

describe("[P2-15] admin team step-up targets (design check MEDIUM 3)", () => {
  const user = "0190a3c4-0000-7000-8000-000000000001";
  const other = "0190a3c4-0000-7000-8000-000000000002";

  it("gives each action its own purpose", () => {
    expect(adminTeamStepUp({ action: "invite", emailKey: "k", role: "support" }).purpose).toBe(
      "admin-invite",
    );
    expect(adminTeamStepUp({ action: "resend", inviteId: user }).purpose).toBe("admin-invite");
    expect(adminTeamStepUp({ action: "role", userId: user, role: "finance" }).purpose).toBe(
      "admin-role",
    );
    expect(adminTeamStepUp({ action: "remove", userId: user }).purpose).toBe("admin-remove");
    expect(adminTeamStepUp({ action: "reset", userId: user }).purpose).toBe("admin-2fa-reset");
  });

  it("binds the target, including the role: a grant for one target or role is a different key", () => {
    const key = (f: Parameters<typeof adminTeamStepUp>[0]) => {
      const t = adminTeamStepUp(f);
      return `${t.purpose}|${t.teamTarget}`;
    };
    const keys = [
      ...ADMIN_TEAM_ROLES.map((role) => key({ action: "invite", emailKey: "a", role })),
      key({ action: "invite", emailKey: "b", role: "support" }),
      ...ADMIN_TEAM_ROLES.map((role) => key({ action: "role", userId: user, role })),
      key({ action: "role", userId: other, role: "support" }),
      key({ action: "remove", userId: user }),
      key({ action: "remove", userId: other }),
      key({ action: "reset", userId: user }),
      key({ action: "resend", inviteId: user }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(key({ action: "role", userId: user, role: "owner" })).toBe(
      `admin-role|role:${user}:owner`,
    );
  });

  it("invite lives: 72 h to join, 24 h to re-enrol (MEDIUM 8); role words", () => {
    expect(ADMIN_INVITE_HOURS).toEqual({ join: 72, reenrol: 24 });
    expect(adminRolePhrase("owner")).toBe("an Owner");
    expect(adminRolePhrase("finance")).toBe("Finance");
  });
});
