// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffBoard, type StaffInviteView } from "./StaffBoard";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/dashboard/staff",
}));
const { resendInviteAction, stepUpForTeamAction } = vi.hoisted(() => ({
  resendInviteAction: vi.fn(),
  stepUpForTeamAction: vi.fn(),
}));
vi.mock("./actions", () => ({ resendInviteAction, stepUpForTeamAction }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("[P5-14] a two-step set-up link is named as one and can be cancelled, never re-sent", () => {
  const row = (id: string, kind: StaffInviteView["kind"]): StaffInviteView => ({
    id,
    kind,
    email: `${id}@example.test`,
    role: "staff",
    expiresAt: "2026-12-24T10:00:00.000Z",
    expired: false,
  });
  render(
    <StaffBoard
      shopId="s1"
      team={[]}
      invites={[row("a", "reenrol"), row("b", "join")]}
      awardCapGold={500}
    />,
  );
  const [link, invite] = screen.getAllByTestId("staff-invite-row");
  if (!link || !invite) throw new Error("two rows expected");
  expect(link).toHaveTextContent("Two-step set-up link · Link works until 24 Dec 2026");
  expect(within(link).queryByTestId("staff-invite-resend")).toBeNull();
  expect(within(link).getByTestId("staff-invite-revoke")).toBeInTheDocument();
  expect(invite).toHaveTextContent("Staff · Link works until");
  expect(within(invite).getByTestId("staff-invite-resend")).toBeInTheDocument();
});

it("[P5-14] a non-UK shop's invite ends on its own calendar day", () => {
  render(
    <StaffBoard
      shopId="s1"
      team={[]}
      invites={[
        {
          id: "a",
          kind: "join",
          email: "a@example.test",
          role: "staff",
          expiresAt: "2026-12-24T22:00:00.000Z",
          expired: false,
        },
      ]}
      awardCapGold={500}
      country="SA"
    />,
  );
  expect(screen.getByTestId("staff-invite-row")).toHaveTextContent("Link works until 25 Dec 2026");
});

it("[P2-04] re-sending an owner invite asks for the code first; a staff invite goes out at once", async () => {
  const sent = { ok: true, data: { inviteId: "x", emailSent: true, emailQueued: false } };
  resendInviteAction.mockResolvedValue(sent);
  stepUpForTeamAction.mockResolvedValue({ ok: true, data: {} });
  const row = (id: string, role: StaffInviteView["role"]): StaffInviteView => ({
    id,
    kind: "join",
    email: `${id}@example.test`,
    role,
    expiresAt: "2026-12-24T10:00:00.000Z",
    expired: true,
  });
  render(
    <StaffBoard
      shopId="s1"
      team={[]}
      invites={[row("own", "owner"), row("stf", "staff")]}
      awardCapGold={500}
    />,
  );
  const [ownerResend, staffResend] = screen.getAllByTestId("staff-invite-resend");
  if (!ownerResend || !staffResend) throw new Error("two invites expected");
  fireEvent.click(staffResend);
  await waitFor(() => {
    expect(resendInviteAction).toHaveBeenCalledWith({ shopId: "s1", inviteId: "stf" });
  });
  expect(stepUpForTeamAction).not.toHaveBeenCalled();
  resendInviteAction.mockClear();

  fireEvent.click(ownerResend);
  fireEvent.change(await screen.findByTestId("staff-code"), { target: { value: "123456" } });
  expect(resendInviteAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("staff-code-confirm"));
  await waitFor(() => {
    expect(resendInviteAction).toHaveBeenCalledWith({ shopId: "s1", inviteId: "own" });
  });
  expect(stepUpForTeamAction).toHaveBeenCalledWith({
    shopId: "s1",
    purpose: "staff-role",
    code: "123456",
  });
  await waitFor(() => {
    expect(screen.queryByTestId("staff-code-dialog")).toBeNull();
  });
});
