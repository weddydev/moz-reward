// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as actions from "./actions";
import { type PasswordLinkTarget, SendPasswordLink } from "./PasswordLinkDialog";

/** P5-14 (docs/plans/fu-A-pwreset.md rule 1): the admin's "Send password link" dialog. */
const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: () => undefined }),
  usePathname: () => "/admin/shops/s1",
}));
vi.mock("./actions", () => ({
  sendPasswordLinkAction: vi.fn(),
  stepUpForPasswordLinkAction: vi.fn(),
}));
vi.mock("../shops/reset-two-step-actions", () => ({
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

const show = (over: Partial<PasswordLinkTarget> = {}): void => {
  render(
    <SendPasswordLink
      target={{ userId: "u1", name: "Sam Staff", shopId: "s1", role: "staff", ...over }}
    />,
  );
  fireEvent.click(screen.getByTestId("password-link"));
};
const options = () => screen.getAllByRole("radio").map((r) => r.closest("label")?.textContent);
const go = (): HTMLElement => screen.getByTestId("password-link-continue");
const pick = (name: string): void => {
  fireEvent.click(screen.getByRole("radio", { name }));
};
async function confirm(): Promise<void> {
  vi.mocked(actions.stepUpForPasswordLinkAction).mockResolvedValue({
    ok: true,
    data: { confirmed: true },
  } as never);
  fireEvent.click(go());
  fireEvent.change(await screen.findByTestId("password-link-step-up-code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByTestId("password-link-step-up-confirm"));
}

describe("[P5-14] Send password link dialog", () => {
  it("Continue waits for how the person was checked; each role has its own checks", () => {
    show();
    expect(go()).toBeDisabled();
    expect(options()).toEqual([
      "Owner confirmed their staff member",
      "Met in person",
      "Another contact we already knew",
    ]);
    expect(screen.getByText(/They can do this themselves/)).toBeInTheDocument();
    pick("Met in person");
    expect(go()).toBeEnabled();
    cleanup();
    show({ role: "owner" });
    expect(options()[0]).toBe("Rang the owner back");
    cleanup();
    show({ role: "admin", shopId: null });
    expect(options()).toEqual(["Met in person", "Another contact we already knew"]);
    expect(screen.queryByText(/They can do this themselves/)).toBeNull();
  });

  it("the code comes first, for this person; then one link, and nothing on the page holds it", async () => {
    vi.mocked(actions.sendPasswordLinkAction).mockResolvedValue({
      ok: true,
      data: { queued: true },
    } as never);
    show();
    pick("Owner confirmed their staff member");
    expect(actions.sendPasswordLinkAction).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    expect(actions.stepUpForPasswordLinkAction).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", code: "123456" }),
    );
    expect(actions.sendPasswordLinkAction).toHaveBeenCalledExactlyOnceWith({
      userId: "u1",
      shopId: "s1",
      checkedBy: "owner_confirmed",
    });
    expect(toastMock).toHaveBeenCalledWith(
      "We're emailing Sam Staff a link to choose a new password.",
      "success",
    );
  });

  it("a refusal, or no connection, comes back into the dialog with the answer kept", async () => {
    vi.mocked(actions.sendPasswordLinkAction)
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "CONFLICT", message: "Something else changed." },
      } as never)
      .mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    pick("Met in person");
    await confirm();
    expect(await screen.findByTestId("password-link-error")).toHaveTextContent(
      "Something else changed.",
    );
    expect(screen.getByRole("radio", { name: "Met in person" })).toBeChecked();
    expect(refresh).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => {
      expect(screen.getByTestId("password-link-error")).toHaveTextContent(
        "The link may be on its way.",
      );
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await confirm();
    await waitFor(() => {
      expect(screen.getByTestId("password-link-error")).toHaveTextContent("You're offline.");
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });
});
