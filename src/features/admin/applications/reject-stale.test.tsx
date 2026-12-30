// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/Toast";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { rejectApplicationAction } from "./actions";
import { ApplicationReview } from "./ApplicationReview";

const refresh = vi.fn();
vi.mock("@/components/ui/Toast", () => ({ toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("./actions", () => ({
  activateApplicationAction: vi.fn(),
  rejectApplicationAction: vi.fn(),
  stepUpForActivationAction: vi.fn(),
}));

beforeEach(() => {
  // jsdom has no <dialog> modal API; matchMedia for the overlay's motion check and ResponsiveDialog.
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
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
  vi.clearAllMocks();
});

const HANDLED = "This application has already been handled.";

/**
 * P2-B close QA minor 5: a reject from a stale tab (someone else already activated or rejected it) showed "already
 * been handled" as an error on the Reason field and the page kept offering Activate and Reject. It is a page-level
 * answer: the dialog closes, the message shows above the actions and as a toast, and the page refreshes to the outcome.
 */
describe("[P2-09] a stale-tab reject", () => {
  it("[P2-09] CONFLICT: closes the dialog, says it above the actions and in a toast, and refreshes the page", async () => {
    vi.mocked(rejectApplicationAction).mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message: HANDLED },
    });
    render(
      <ApplicationReview
        applicationId="0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11"
        businessName="Corner Shop"
        appliedPlan="monthly"
        currency="GBP"
        prices={NO_PLAN_PRICES}
        template="cafe"
        today="2026-12-07"
        canActivate={false}
        canReject
        settingsReady={false}
        canEditSettings={false}
        details={null}
        notes={null}
      />,
    );
    fireEvent.click(screen.getByTestId("reject-open"));
    fireEvent.change(screen.getByTestId("reject-reason"), {
      target: { value: "We can only take shops with a UK street address for now." },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("reject-confirm"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("activation-error").textContent).toContain(HANDLED);
    // Not a Reason error: the dialog is closing (or gone) and its field carries no error.
    expect(screen.queryByTestId("reject-reason")?.getAttribute("aria-invalid") ?? null).not.toBe(
      "true",
    );
    expect(vi.mocked(toast)).toHaveBeenCalledWith(HANDLED, "info");
    expect(refresh).toHaveBeenCalled();
    expect(document.querySelector("dialog")?.dataset["state"] ?? "closed").not.toBe("open");
  });

  it("[P2-09] a reason the server refuses still lands on the Reason field, the dialog stays open", async () => {
    vi.mocked(rejectApplicationAction).mockResolvedValue({
      ok: false,
      error: {
        code: "VALIDATION",
        message: "Check the reason.",
        fieldErrors: { reason: ["Write at least 10 characters."] },
      },
    });
    render(
      <ApplicationReview
        applicationId="0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11"
        businessName="Corner Shop"
        appliedPlan="monthly"
        currency="GBP"
        prices={NO_PLAN_PRICES}
        template="cafe"
        today="2026-12-07"
        canActivate={false}
        canReject
        settingsReady={false}
        canEditSettings={false}
        details={null}
        notes={null}
      />,
    );
    fireEvent.click(screen.getByTestId("reject-open"));
    fireEvent.change(screen.getByTestId("reject-reason"), {
      target: { value: "We can only take shops with a UK street address for now." },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("reject-confirm"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("reject-reason").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByTestId("activation-error")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
