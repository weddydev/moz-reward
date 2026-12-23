import { describe, expect, it } from "vitest";
import { inviteDoneNotice, inviteDonePath } from "./staff-invite";

describe("[P2-15] invite page: where an accepted invite leads", () => {
  it("sends shop staff to sign in for the dashboard", () => {
    expect(inviteDonePath({ team: "shop", kind: "join" })).toBe(
      "/staff/sign-in?joined=1&returnTo=%2Fdashboard",
    );
  });

  it("sends an admin to sign in for the admin console after joining", () => {
    expect(inviteDonePath({ team: "admin", kind: "join" })).toBe(
      "/staff/sign-in?joined=1&returnTo=%2Fadmin",
    );
  });

  it("sends an admin to sign in after a re-enrolment too (its session isn't MFA-verified), not to /admin", () => {
    const path = inviteDonePath({ team: "admin", kind: "reenrol" });
    expect(path).toBe("/staff/sign-in?reenrolled=1&returnTo=%2Fadmin");
    expect(path.startsWith("/admin")).toBe(false);
  });
});

describe("[P5-14] a shop member's two-step reset", () => {
  it("[P5-14] sends them to sign in for the dashboard, saying two-step is set up again, not that they joined", () => {
    const path = inviteDonePath({ team: "shop", kind: "reenrol" });
    expect(path).toBe("/staff/sign-in?reenrolled=1&returnTo=%2Fdashboard");
    expect(inviteDoneNotice(new URL(path, "https://x.test").searchParams)).toBe(
      "Two-step verification is set up again. Sign in with your password and the code from your app.",
    );
  });
});

describe("[P2-15] staff sign-in: the notice after an accepted invite (FOLLOWUPS P2-15 B2)", () => {
  const notice = (path: string) => inviteDoneNotice(new URL(path, "https://x.test").searchParams);

  it("says a re-enrolled admin's two-step verification is set up again, not that they joined", () => {
    const text = notice(inviteDonePath({ team: "admin", kind: "reenrol" }));
    expect(text).toBe(
      "Two-step verification is set up again. Sign in with your password and the code from your app.",
    );
    expect(text).not.toMatch(/joined/i);
  });

  it("welcomes someone who joined a shop or the admin team", () => {
    const joined = "You've joined the team. Sign in with your password and the code from your app.";
    expect(notice(inviteDonePath({ team: "shop", kind: "join" }))).toBe(joined);
    expect(notice(inviteDonePath({ team: "admin", kind: "join" }))).toBe(joined);
  });

  it("shows nothing on a plain sign-in", () => {
    expect(notice("/staff/sign-in?returnTo=%2Fdashboard")).toBeNull();
  });
});
