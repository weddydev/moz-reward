import { describe, expect, it } from "vitest";
import {
  ROLE_OPTIONS,
  stepUpCopy,
  teamInviteView,
  teamMembersView,
  teamSuccessMessage,
  twoFactorView,
} from "./view";

const SELF = "0190a3c4-0000-7000-8000-000000000001";
const OTHER = "0190a3c4-0000-7000-8000-000000000002";
const GONE = "0190a3c4-0000-7000-8000-000000000003";

const member = (over: Partial<Parameters<typeof teamMembersView>[0][number]> = {}) => ({
  userId: OTHER,
  name: "Sam Patel",
  email: "sam@example.com",
  role: "support" as const,
  active: true,
  totp: true,
  passkeys: 0,
  addedAt: new Date("2026-11-07T12:00:00Z"),
  invitedByName: "Aisha Khan",
  ...over,
});

describe("[P5-07] admin Team page: the sealed break-glass owner", () => {
  it("[P5-07] lists the break-glass owner with no role change, removal or 2FA reset", () => {
    const [row] = teamMembersView(
      [member({ role: "owner", breakGlass: true, invitedByName: null })],
      SELF,
    );
    expect(row).toMatchObject({
      breakGlass: true,
      active: true,
      can: { role: false, remove: false, reset: false, passwordLink: false },
    });
  });
  it("[P5-07] every other admin is not break-glass (absent = false)", () => {
    const [row] = teamMembersView([member()], SELF);
    expect(row?.breakGlass).toBe(false);
  });
});

describe("[P2-15] admin Team page view", () => {
  it("names the second factor: On, Passkey only, or Off", () => {
    expect(twoFactorView({ totp: true, passkeys: 0 })).toMatchObject({ label: "On", tone: "open" });
    expect(twoFactorView({ totp: true, passkeys: 2 }).detail).toBe(
      "Authenticator app and 2 passkeys",
    );
    expect(twoFactorView({ totp: false, passkeys: 1 })).toMatchObject({
      label: "Passkey",
      detail: "1 passkey, no authenticator app",
    });
    expect(twoFactorView({ totp: false, passkeys: 0 })).toMatchObject({
      label: "Off",
      tone: "warning",
    });
  });

  it("lists active admins before removed ones, marks you, and offers no reset of your own factor", () => {
    const rows = teamMembersView(
      [
        member({ userId: GONE, name: "Gone Admin", active: false }),
        member({ userId: SELF, name: "Aisha Khan", role: "owner", invitedByName: null }),
        member(),
      ],
      SELF,
    );
    expect(rows.map((r) => r.userId)).toEqual([SELF, OTHER, GONE]);
    const [self, other, gone] = rows;
    expect(self).toMatchObject({
      self: true,
      roleLabel: "Owner",
      can: { role: true, remove: true, reset: false, passwordLink: false },
      invitedBy: null,
    });
    expect(other).toMatchObject({
      self: false,
      roleLabel: "Support",
      added: "7 Nov 2026",
      invitedBy: "Aisha Khan",
      can: { role: true, remove: true, reset: true, passwordLink: true },
    });
    expect(gone).toMatchObject({
      active: false,
      can: { role: false, remove: false, reset: false, passwordLink: false },
    });
  });

  it("shows an open invite's expiry, or Expired once it has passed (to the minute)", () => {
    const expiresAt = new Date("2026-12-07T17:00:00Z");
    const invite = {
      id: OTHER,
      email: "new@example.com",
      role: "finance" as const,
      kind: "join" as const,
      expiresAt,
      createdAt: new Date("2026-12-04T17:00:00Z"),
      expired: false,
    };
    expect(teamInviteView(invite)).toMatchObject({
      roleLabel: "Finance",
      kindLabel: "Invite",
      status: { label: "Expires 7 Dec 2026, 17:00", tone: "open" },
      invited: "Invited 4 Dec 2026",
    });
    expect(teamInviteView({ ...invite, expired: true })).toMatchObject({
      status: { label: "Expired", tone: "closed" },
    });
    expect(teamInviteView({ ...invite, kind: "reenrol" }).kindLabel).toBe("Re-enrolment");
  });

  it("offers every role an owner may give", () => {
    expect(ROLE_OPTIONS.map((o) => o.value)).toEqual(["owner", "support", "moderator", "finance"]);
    expect(ROLE_OPTIONS.map((o) => o.label)).toEqual(["Owner", "Support", "Moderator", "Finance"]);
  });

  it("explains each step-up by what it confirms; removal and reset are destructive", () => {
    const name = "Sam Patel";
    expect(stepUpCopy({ action: "invite", email: "a@b.com", role: "owner" }, name)).toMatchObject({
      confirm: "Confirm and invite",
      destructive: false,
    });
    expect(
      stepUpCopy({ action: "invite", email: "a@b.com", role: "owner" }, name).description,
    ).toContain("a@b.com as an Owner");
    expect(
      stepUpCopy({ action: "role", userId: OTHER, role: "finance" }, name).description,
    ).toContain("Sam Patel's role to Finance");
    expect(stepUpCopy({ action: "remove", userId: OTHER }, name)).toMatchObject({
      destructive: true,
      confirm: "Confirm and remove",
    });
    expect(stepUpCopy({ action: "reset", userId: OTHER }, name)).toMatchObject({
      destructive: true,
    });
    expect(stepUpCopy({ action: "resend", inviteId: OTHER }, name).confirm).toBe(
      "Confirm and resend",
    );
  });

  it("says invites are queued, not sent, and when the change signs you out", () => {
    expect(teamSuccessMessage({ action: "invite", email: "a@b.com", role: "support" }, "")).toBe(
      "Invite queued for a@b.com. It goes out in a moment.",
    );
    expect(teamSuccessMessage({ action: "resend", inviteId: OTHER }, "")).toBe(
      "A new link is queued. The old one no longer works.",
    );
    expect(
      teamSuccessMessage({ action: "role", userId: OTHER, role: "finance" }, "Sam Patel"),
    ).toBe("Sam Patel is now Finance. They've been signed out.");
    expect(teamSuccessMessage({ action: "remove", userId: OTHER }, "Sam Patel")).toBe(
      "Sam Patel was removed from the team.",
    );
    expect(teamSuccessMessage({ action: "reset", userId: OTHER }, "Sam Patel")).toBe(
      "Sam Patel's two-step verification was reset. A link to set it up again is queued.",
    );
  });
});

describe("[P5-14] admin Team page: the last password link", () => {
  it("its line is on the person's own row; a removed admin has none", () => {
    const now = new Date("2026-12-24T09:01:00Z");
    const link = { askedAt: now, expiresAt: null, mailed: false, refused: false, used: false };
    const rows = teamMembersView(
      [member(), member({ userId: SELF }), member({ userId: GONE, active: false })],
      SELF,
      new Map([
        [OTHER, link],
        [GONE, link],
      ]),
      now,
    );
    expect(rows.map((r) => [r.userId, r.passwordLink])).toEqual([
      [OTHER, "Password link on its way."],
      [SELF, null],
      [GONE, null],
    ]);
  });
});
