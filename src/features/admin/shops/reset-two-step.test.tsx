// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as actions from "./reset-two-step-actions";
import { checksFor, ResetTwoStep } from "./ResetTwoStep";

/** P5-14 (docs/plans/fu-A-mfareset.md rules 1–2): the shop page's "Reset two-step" dialog. */
const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: () => undefined }),
  usePathname: () => "/admin/shops/s1",
}));
vi.mock("./reset-two-step-actions", () => ({
  resetStaffTwoStepAction: vi.fn(),
  stepUpForStaffTwoStepResetAction: vi.fn(),
}));

beforeEach(() => {
  // jsdom has no <dialog> modal API and no matchMedia (as in ../network-errors.test.tsx).
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const show = (role: "owner" | "staff" = "staff", otherShops = 0): void => {
  render(
    <ResetTwoStep shopId="s1" userId="u1" name="Sam Staff" role={role} otherShops={otherShops} />,
  );
  fireEvent.click(screen.getByTestId("two-step-reset"));
};
const pick = (name: string): void => {
  fireEvent.click(screen.getByRole("radio", { name }));
};
const go = (): HTMLElement => screen.getByTestId("two-step-reset-continue");
async function confirm(): Promise<void> {
  vi.mocked(actions.stepUpForStaffTwoStepResetAction).mockResolvedValue({
    ok: true,
    data: { confirmed: true },
  } as never);
  fireEvent.click(go());
  fireEvent.change(await screen.findByTestId("two-step-reset-step-up-code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByTestId("two-step-reset-step-up-confirm"));
}

describe("[P5-14] Reset two-step dialog", () => {
  it("offers each role its own ring-back, and only the last two checks when the number is in doubt", () => {
    const labels = (role: "owner" | "staff", lost: boolean) =>
      checksFor(role, lost).map((c) => c.label);
    expect(labels("owner", false)).toEqual([
      "Rang the owner back",
      "Met in person",
      "Another contact we already knew",
    ]);
    expect(labels("staff", false)).toEqual([
      "Owner confirmed their staff member",
      "Met in person",
      "Another contact we already knew",
    ]);
    for (const role of ["owner", "staff"] as const) {
      expect(labels(role, true)).toEqual(["Met in person", "Another contact we already knew"]);
    }
  });

  it("Continue waits for both answers; answering that the number is lost drops a check that rang it", () => {
    show();
    expect(go()).toBeDisabled();
    expect(screen.queryByText("How did you check who they are?")).toBeNull();
    pick("No");
    pick("Owner confirmed their staff member");
    expect(go()).toBeEnabled();
    pick("Yes, or I'm not sure");
    expect(screen.queryByRole("radio", { name: "Owner confirmed their staff member" })).toBeNull();
    expect(go()).toBeDisabled();
    pick("Met in person");
    expect(go()).toBeEnabled();
  });

  it("says how many other shops it signs them out of", () => {
    show("staff", 2);
    expect(screen.getByText(/including 2 other shops they work at/)).toBeInTheDocument();
  });

  it("the code comes first, then one reset with both answers", async () => {
    vi.mocked(actions.resetStaffTwoStepAction).mockResolvedValue({
      ok: true,
      data: { reset: true, otherShops: 0 },
    } as never);
    show("owner");
    pick("No");
    pick("Rang the owner back");
    expect(actions.resetStaffTwoStepAction).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    expect(actions.stepUpForStaffTwoStepResetAction).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "s1", userId: "u1", code: "123456" }),
    );
    expect(actions.resetStaffTwoStepAction).toHaveBeenCalledExactlyOnceWith({
      shopId: "s1",
      userId: "u1",
      numberLost: false,
      checkedBy: "rang_owner",
    });
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining("Sam Staff"), "success");
  });

  it("a refusal, or no connection, comes back into the dialog with the answers kept", async () => {
    vi.mocked(actions.resetStaffTwoStepAction)
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "CONFLICT", message: "Something else changed." },
      } as never)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    show();
    pick("Yes, or I'm not sure");
    pick("Met in person");
    await confirm();
    expect(await screen.findByTestId("two-step-reset-error")).toHaveTextContent(
      "Something else changed.",
    );
    expect(screen.getByRole("radio", { name: "Met in person" })).toBeChecked();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await confirm();
    await waitFor(() => {
      expect(screen.getByTestId("two-step-reset-error")).toHaveTextContent(
        "You're offline. The reset may have gone through.",
      );
    });
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("the answer is lost on the way back: it says the reset may have gone through, and reloads how the link stands", async () => {
    vi.mocked(actions.resetStaffTwoStepAction).mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    show("owner");
    pick("No");
    pick("Rang the owner back");
    await confirm();
    const said = await screen.findByTestId("two-step-reset-error");
    expect(said).toHaveTextContent("The reset may have gone through.");
    expect(said).not.toHaveTextContent(/couldn't reach|try again/i);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });
});
