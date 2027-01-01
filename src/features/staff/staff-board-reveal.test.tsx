// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffBoard, type StaffInviteView, type StaffMemberView } from "./StaffBoard";

/** P5-14 (FOLLOWUPS 105): letting staff see customers' phone numbers asks the owner for a fresh code first. */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/dashboard/staff",
}));
const actions = vi.hoisted(() => ({
  inviteStaffAction: vi.fn(),
  resendInviteAction: vi.fn(),
  stepUpForTeamAction: vi.fn(),
  updateStaffMemberAction: vi.fn(),
}));
vi.mock("./actions", () => actions);

const LABEL = "Can see customers' phone numbers";
const refused = (code: string, message: string) => ({ ok: false, error: { code, message } });

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  actions.stepUpForTeamAction.mockResolvedValue({ ok: true, data: {} });
  actions.updateStaffMemberAction.mockResolvedValue({ ok: true, data: { saved: true } });
  const sent = { ok: true, data: { inviteId: "i1", emailSent: true, emailQueued: false } };
  actions.inviteStaffAction.mockResolvedValue(sent);
  actions.resendInviteAction.mockResolvedValue(sent);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const nia = (canRevealPhone: boolean): StaffMemberView => ({
  staffId: "m1",
  name: "Nia",
  email: "nia@example.test",
  role: "staff",
  active: true,
  perAwardLimit: 100,
  canRevealPhone,
  canManageOffers: false,
  isYou: false,
});
const board = (team: StaffMemberView[], invites: StaffInviteView[] = []) =>
  render(<StaffBoard shopId="s1" team={team} invites={invites} awardCapGold={500} />);
const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

describe("[P5-14] editing a staff member", () => {
  const openEdit = (canRevealPhone: boolean) => {
    board([nia(canRevealPhone)]);
    fireEvent.click(screen.getByTestId("staff-edit"));
  };

  it("turning it on waits for six digits, then confirms them before saving", async () => {
    openEdit(false);
    expect(screen.queryByTestId("staff-edit-code")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    expect(screen.getByTestId("staff-edit-save")).toBeDisabled();
    type("staff-edit-code", "123456");
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await waitFor(() => {
      expect(actions.updateStaffMemberAction).toHaveBeenCalledWith(
        expect.objectContaining({ staffId: "m1", canRevealPhone: true }),
      );
    });
    expect(actions.stepUpForTeamAction).toHaveBeenCalledWith({
      shopId: "s1",
      purpose: "staff-reveal",
      code: "123456",
    });
  });

  it("a wrong code saves nothing and is said at the code", async () => {
    actions.stepUpForTeamAction.mockResolvedValue(refused("VALIDATION", "That code isn't right."));
    openEdit(false);
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    type("staff-edit-code", "000000");
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await waitFor(() => {
      expect(screen.getByTestId("staff-edit-code")).toHaveAccessibleDescription(
        /That code isn't right/,
      );
    });
    expect(actions.updateStaffMemberAction).not.toHaveBeenCalled();
  });

  it("a limit refused after the code asks for no second code: the confirmation still stands", async () => {
    actions.updateStaffMemberAction.mockResolvedValueOnce(refused("VALIDATION", "At most 500."));
    openEdit(false);
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    type("staff-edit-limit", "900");
    type("staff-edit-code", "123456");
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await screen.findByText("At most 500.");
    type("staff-edit-limit", "90");
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await waitFor(() => {
      expect(actions.updateStaffMemberAction).toHaveBeenCalledTimes(2);
    });
    expect(actions.stepUpForTeamAction).toHaveBeenCalledTimes(1);
  });

  it("already on, or being turned off: no code; if the server asks after all, the field appears", async () => {
    actions.updateStaffMemberAction.mockResolvedValueOnce(
      refused("MFA_REQUIRED", "Please confirm it's you."),
    );
    openEdit(true);
    expect(screen.queryByTestId("staff-edit-code")).toBeNull();
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await screen.findByTestId("staff-edit-code");
    type("staff-edit-code", "123456");
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    expect(screen.queryByTestId("staff-edit-code")).toBeNull();
    fireEvent.click(screen.getByTestId("staff-edit-save"));
    await waitFor(() => {
      expect(actions.updateStaffMemberAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ canRevealPhone: false }),
      );
    });
    expect(actions.stepUpForTeamAction).not.toHaveBeenCalled();
  });
});

describe("[P5-14] inviting", () => {
  it("a staff invite with the permission needs the code; without it none is asked", async () => {
    board([]);
    fireEvent.click(screen.getByTestId("staff-invite-open"));
    type("staff-invite-email", "sam@example.test");
    expect(screen.queryByTestId("staff-invite-code")).toBeNull();
    expect(screen.getByTestId("staff-invite-send")).toBeEnabled();
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    expect(screen.getByTestId("staff-invite-send")).toBeDisabled();
    type("staff-invite-code", "123456");
    fireEvent.click(screen.getByTestId("staff-invite-send"));
    await waitFor(() => {
      expect(actions.inviteStaffAction).toHaveBeenCalledWith(
        expect.objectContaining({ role: "staff", canRevealPhone: true }),
      );
    });
    expect(actions.stepUpForTeamAction).toHaveBeenCalledWith({
      shopId: "s1",
      purpose: "staff-reveal",
      code: "123456",
    });
  });

  it("changing the role drops an accepted code: an owner invite asks for its own", async () => {
    actions.inviteStaffAction.mockResolvedValueOnce(refused("VALIDATION", "Already on your team."));
    board([]);
    fireEvent.click(screen.getByTestId("staff-invite-open"));
    type("staff-invite-email", "sam@example.test");
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    type("staff-invite-code", "123456");
    fireEvent.click(screen.getByTestId("staff-invite-send"));
    await screen.findByText("Already on your team.");
    // Accepted: it stands for another try of the same kind.
    expect(screen.getByTestId("staff-invite-send")).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "Owner" }));
    expect(screen.getByTestId("staff-invite-code")).toHaveValue("");
    expect(screen.getByTestId("staff-invite-send")).toBeDisabled();
    type("staff-invite-code", "654321");
    fireEvent.click(screen.getByTestId("staff-invite-send"));
    await waitFor(() => {
      expect(actions.inviteStaffAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ role: "owner", canRevealPhone: false }),
      );
    });
    expect(actions.stepUpForTeamAction).toHaveBeenLastCalledWith({
      shopId: "s1",
      purpose: "staff-role",
      code: "654321",
    });
  });

  it("sending such an invite again asks for the code too", async () => {
    board(
      [],
      [
        {
          id: "i1",
          kind: "join",
          email: "sam@example.test",
          role: "staff",
          canRevealPhone: true,
          expiresAt: "2026-12-24T10:00:00.000Z",
          expired: true,
        },
      ],
    );
    fireEvent.click(screen.getByTestId("staff-invite-resend"));
    fireEvent.change(await screen.findByTestId("staff-code"), { target: { value: "123456" } });
    expect(actions.resendInviteAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("staff-code-dialog")).toHaveTextContent(/phone numbers/);
    fireEvent.click(screen.getByTestId("staff-code-confirm"));
    await waitFor(() => {
      expect(actions.resendInviteAction).toHaveBeenCalledWith({ shopId: "s1", inviteId: "i1" });
    });
    expect(actions.stepUpForTeamAction).toHaveBeenCalledWith({
      shopId: "s1",
      purpose: "staff-reveal",
      code: "123456",
    });
  });
});
