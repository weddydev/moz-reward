import { describe, expect, it } from "vitest";
import { inviteDonePath } from "./staff-invite";

describe("[P2-15] invite page: where an accepted invite leads", () => {
  it("sends shop staff to sign in for the dashboard", () => {
    expect(inviteDonePath({ team: "shop" })).toBe("/staff/sign-in?joined=1&returnTo=%2Fdashboard");
  });

  it("sends an admin to sign in for the admin console after joining", () => {
    expect(inviteDonePath({ team: "admin", kind: "join" })).toBe(
      "/staff/sign-in?joined=1&returnTo=%2Fadmin",
    );
  });

  it("sends an admin to sign in after a re-enrolment too (its session isn't MFA-verified), not to /admin", () => {
    const path = inviteDonePath({ team: "admin", kind: "reenrol" });
    expect(path).toBe("/staff/sign-in?joined=1&returnTo=%2Fadmin");
    expect(path.startsWith("/admin")).toBe(false);
  });
});
