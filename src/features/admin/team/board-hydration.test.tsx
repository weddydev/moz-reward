// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TeamInviteView, TeamMemberView } from "./view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/team",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("../password-link/actions", () => ({
  sendPasswordLinkAction: vi.fn(),
  stepUpForPasswordLinkAction: vi.fn(),
}));
vi.mock("./actions", () => ({
  changeAdminRoleAction: vi.fn(),
  inviteAdminAction: vi.fn(),
  removeAdminAction: vi.fn(),
  resendAdminInviteAction: vi.fn(),
  resetAdminSecondFactorAction: vi.fn(),
  revokeAdminInviteAction: vi.fn(),
  stepUpForAdminTeamAction: vi.fn(),
}));

const { TeamBoard } = await import("./TeamBoard");

const member: TeamMemberView = {
  userId: "u2",
  name: "Sam Patel",
  email: "sam@example.test",
  role: "support",
  roleLabel: "Support",
  active: true,
  self: false,
  twoFactor: { label: "On", detail: "Authenticator app", tone: "open" },
  added: "4 Dec 2026",
  invitedBy: "Ann Owner",
  breakGlass: false,
  can: { role: true, remove: true, reset: true, passwordLink: true },
  passwordLink: null,
};

const invite: TeamInviteView = {
  id: "i1",
  email: "new@example.test",
  roleLabel: "Finance",
  kindLabel: "Invite",
  status: { label: "Expires 11 Dec 2026, 09:00", tone: "open" },
  invited: "Invited 9 Dec 2026",
};

function openTag(html: string, label: string): string {
  return (
    (html.match(/<ul[^>]*>/g) ?? []).find((tag) => tag.includes(`aria-label="${label}"`)) ?? ""
  );
}

/**
 * KI-321 sweep (P3-14, FOLLOWUPS [P3-14]): the server can't know the width, so it sends the phone cards; a desktop
 * swaps in the table once React runs. "Manage", "Resend" or "Revoke" tapped on the server's card before then has no
 * handler and is lost. Both card lists are inert and marked `data-hydrating` until React owns them.
 */
describe("[P3-14] Admin team: the server's card lists wait for React (KI-321)", () => {
  it("[P3-14] the members and invites card lists are inert and marked data-hydrating", () => {
    const html = renderToString(<TeamBoard members={[member]} invites={[invite]} />);
    for (const label of ["Admin team", "Open invites"]) {
      const list = openTag(html, label);
      expect(list, label).not.toBe("");
      expect(list, label).toContain('inert=""');
      expect(list, label).toContain('data-hydrating=""');
    }
  });
});
