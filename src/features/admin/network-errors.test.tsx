// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as applications from "./applications/actions";
import { ApplicationNotes } from "./applications/ApplicationNotes";
import { ApplicationReview } from "./applications/ApplicationReview";
import { ResendOwnerInvite } from "./applications/ResendOwnerInvite";
import * as plans from "./plans/actions";
import { InvoiceSettingsCard } from "./plans/InvoiceSettingsCard";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("./plans/actions", () => ({ saveInvoiceSettingsAction: vi.fn() }));
vi.mock("./applications/actions", () => ({
  addApplicationNoteAction: vi.fn(),
  activateApplicationAction: vi.fn(),
  rejectApplicationAction: vi.fn(),
  stepUpForActivationAction: vi.fn(),
  resendOwnerInviteAction: vi.fn(),
}));

const UNREACHABLE = "We couldn't reach Moz Rewards. Please try again.";
const OFFLINE = "You're offline. Check your connection and try again.";
const lost = (): Promise<never> => Promise.reject(new TypeError("Failed to fetch"));

const review = (): React.JSX.Element => (
  <ApplicationReview
    applicationId="a1"
    businessName="Brew & Bloom"
    appliedPlan="monthly"
    template="cafe"
    today="2026-12-03"
    canActivate
    canReject
    settingsReady
    canEditSettings={false}
    details={null}
    notes={null}
  />
);

beforeEach(() => {
  // jsdom has no <dialog> modal API (as in overlay.test.tsx); matchMedia for the overlay's motion check.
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
  vi.mocked(applications.addApplicationNoteAction).mockImplementation(lost);
  vi.mocked(applications.activateApplicationAction).mockImplementation(lost);
  vi.mocked(applications.rejectApplicationAction).mockImplementation(lost);
  vi.mocked(applications.stepUpForActivationAction).mockImplementation(lost);
  vi.mocked(applications.resendOwnerInviteAction).mockImplementation(lost);
  vi.mocked(plans.saveInvoiceSettingsAction).mockImplementation(lost);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

/**
 * CR-M1 (P2-B close code review): a server action that never answers (offline, server down) throws in the client.
 * Every admin form catches it, says so in plain words and stays usable for a retry, instead of an unhandled
 * rejection and a silent form.
 */
describe("[P2-09] admin forms say so when the server can't be reached (CR-M1)", () => {
  it("[P2-09] invoice details: the save shows the unreachable message and the button works again", async () => {
    render(<InvoiceSettingsCard settings={null} canEdit />);
    fireEvent.change(screen.getByLabelText("Company name"), { target: { value: "Moz Ltd" } });
    fireEvent.click(screen.getByTestId("invoice-details-save"));
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
    expect(screen.getByLabelText("Company name")).toHaveValue("Moz Ltd");
    expect(screen.getByTestId("invoice-details-save")).toBeEnabled();
  });

  it("[P2-09] application note: offline keeps the text and says the visitor is offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<ApplicationNotes applicationId="a1" notes={[]} />);
    fireEvent.change(screen.getByTestId("application-note-input"), {
      target: { value: "Called the owner" },
    });
    fireEvent.click(screen.getByTestId("application-note-add"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("application-note-input")).toHaveValue("Called the owner");
  });

  it("[P2-09] owner invite re-send: an error toast, not a silent button", async () => {
    render(<ResendOwnerInvite applicationId="a1" />);
    fireEvent.click(screen.getByTestId("owner-invite-resend"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(UNREACHABLE, "error");
    });
    expect(screen.getByTestId("owner-invite-resend")).toBeEnabled();
  });

  it("[P2-09] step-up: the code dialog shows the unreachable message", async () => {
    render(review());
    fireEvent.click(screen.getByTestId("activation-submit"));
    fireEvent.change(await screen.findByTestId("step-up-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("step-up-confirm"));
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
  });

  it("[P2-09] activation: after a confirmed step-up a lost answer shows on the form, ready to retry", async () => {
    vi.mocked(applications.stepUpForActivationAction).mockResolvedValue({
      ok: true,
      data: { confirmed: true },
    });
    render(review());
    fireEvent.click(screen.getByTestId("activation-submit"));
    fireEvent.change(await screen.findByTestId("step-up-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("step-up-confirm"));
    expect(await screen.findByTestId("activation-error")).toHaveTextContent(UNREACHABLE);
    expect(applications.activateApplicationAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("activation-submit")).toBeEnabled();
  });

  it("[P2-09] rejection: the dialog keeps the reason and shows the unreachable message", async () => {
    render(review());
    fireEvent.click(screen.getByTestId("reject-open"));
    const reason = "We can only take shops in Greater Manchester for now.";
    fireEvent.change(await screen.findByTestId("reject-reason"), { target: { value: reason } });
    fireEvent.click(screen.getByTestId("reject-confirm"));
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
    expect(screen.getByTestId("reject-reason")).toHaveValue(reason);
  });
});
