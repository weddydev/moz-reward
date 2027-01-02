// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNEXPECTED_ERROR_MESSAGE } from "@/features/auth/network";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import * as applications from "./applications/actions";
import { ApplicationNotes } from "./applications/ApplicationNotes";
import { ApplicationReview } from "./applications/ApplicationReview";
import { ResendOwnerInvite } from "./applications/ResendOwnerInvite";
import * as audit from "./audit/actions";
import { AuditExport } from "./audit/AuditExport";
import * as content from "./content/actions";
import { AwardCapCard } from "./content/AwardCapCard";
import * as customers from "./customers/actions";
import { CustomerBlockActions } from "./customers/CustomerBlockActions";
import { CustomerDataActions } from "./customers/CustomerDataActions";
import { CustomerRecoveryActions } from "./customers/CustomerRecoveryActions";
import { CustomersLookup } from "./customers/CustomersLookup";
import { OpenRecovery } from "./customers/OpenRecovery";
import * as offers from "./offers/actions";
import { RemoveOffer } from "./offers/RemoveOffer";
import * as plans from "./plans/actions";
import * as creditNotes from "./plans/credit-note-actions";
import { CREDIT_NOTE_UNCONFIRMED, CreditNoteButton } from "./plans/CreditNotes";
import { InvoiceSettingsCard } from "./plans/InvoiceSettingsCard";
import { PlanPricesCard } from "./plans/PlanPricesCard";
import * as shops from "./shops/actions";
import { ShopActions } from "./shops/ShopActions";
import * as viewAs from "./shops/view-as-actions";
import { StepUpDialog } from "./StepUpDialog";
import * as team from "./team/actions";
import { TeamBoard } from "./team/TeamBoard";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/admin/audit",
}));
vi.mock("./audit/actions", () => ({ stepUpForAuditExportAction: vi.fn() }));
vi.mock("./content/actions", () => ({
  setAwardCapAction: vi.fn(),
  stepUpForAwardCapAction: vi.fn(),
}));
vi.mock("./customers/actions", () => ({
  blockCustomerAction: vi.fn(),
  unblockCustomerAction: vi.fn(),
  openDataRequestAction: vi.fn(),
  eraseCustomerAction: vi.fn(),
  stepUpForEraseAction: vi.fn(),
  approveRecoveryAction: vi.fn(),
  cancelRecoveryAction: vi.fn(),
  stepUpForRecoveryAction: vi.fn(),
  searchCustomersAction: vi.fn(),
  findRecoveryShopsAction: vi.fn(),
  openRecoveryAction: vi.fn(),
}));
vi.mock("./offers/actions", () => ({ removeOfferAction: vi.fn() }));
vi.mock("./plans/credit-note-actions", () => ({
  issueCreditNoteAction: vi.fn(),
  stepUpForCreditNoteAction: vi.fn(),
}));
vi.mock("./shops/actions", () => ({
  closeShopAction: vi.fn(),
  removeShopSocialLinkAction: vi.fn(),
  restoreShopAction: vi.fn(),
  stepUpForShopCloseAction: vi.fn(),
  suspendShopAction: vi.fn(),
}));
vi.mock("./shops/view-as-actions", () => ({ startViewAsAction: vi.fn() }));
vi.mock("./team/actions", () => ({
  changeAdminRoleAction: vi.fn(),
  inviteAdminAction: vi.fn(),
  removeAdminAction: vi.fn(),
  resendAdminInviteAction: vi.fn(),
  resetAdminSecondFactorAction: vi.fn(),
  revokeAdminInviteAction: vi.fn(),
  stepUpForAdminTeamAction: vi.fn(),
}));
vi.mock("./plans/actions", () => ({
  saveInvoiceSettingsAction: vi.fn(),
  savePlanPricesAction: vi.fn(),
}));
vi.mock("./applications/actions", () => ({
  addApplicationNoteAction: vi.fn(),
  activateApplicationAction: vi.fn(),
  rejectApplicationAction: vi.fn(),
  stepUpForActivationAction: vi.fn(),
  resendOwnerInviteAction: vi.fn(),
  stepUpForOwnerInviteAction: vi.fn(),
}));

const UNREACHABLE = "We couldn't reach Moz Rewards. Please try again.";
const OFFLINE = "You're offline. Check your connection and try again.";
const lost = (): Promise<never> => Promise.reject(new TypeError("Failed to fetch"));

const review = (): React.JSX.Element => (
  <ApplicationReview
    applicationId="a1"
    businessName="Brew & Bloom"
    appliedPlan="monthly"
    currency="GBP"
    prices={NO_PLAN_PRICES}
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
  vi.mocked(applications.stepUpForOwnerInviteAction).mockImplementation(lost);
  vi.mocked(plans.saveInvoiceSettingsAction).mockImplementation(lost);
  for (const mod of [audit, content, customers, offers, creditNotes, shops, viewAs, team]) {
    for (const fn of Object.values(mod))
      vi.mocked(fn as () => Promise<unknown>).mockImplementation(lost);
  }
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
});

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  // Give a stray rejection a turn to surface before checking none did (QA: "Failed to fetch" as a page error).
  await new Promise((r) => setTimeout(r, 0));
  process.off("unhandledRejection", onUnhandled);
  expect(unhandled).toEqual([]);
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

  it("[IC-5] prices outside the UK: the form keeps the amounts and says why nothing was saved", async () => {
    vi.mocked(plans.savePlanPricesAction).mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PlanPricesCard prices={NO_PLAN_PRICES} canEdit />);
    fireEvent.change(screen.getByTestId("plan-price-SAR-monthly"), { target: { value: "95" } });
    fireEvent.click(screen.getByTestId("plan-prices-save"));
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
    expect(screen.getByTestId("plan-price-SAR-monthly")).toHaveValue("95");
    expect(screen.getByTestId("plan-prices-save")).toBeEnabled();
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

  it("[P5-14] owner invite re-send: asks for a code first; a lost step-up says so and sends nothing", async () => {
    render(<ResendOwnerInvite applicationId="a1" />);
    fireEvent.click(screen.getByTestId("owner-invite-resend"));
    await stepUp("owner-invite-step-up");
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
    expect(applications.stepUpForOwnerInviteAction).toHaveBeenCalledWith({
      applicationId: "a1",
      code: "123456",
    });
    expect(applications.resendOwnerInviteAction).not.toHaveBeenCalled();
  });

  it("[P2-09] owner invite re-send: after the code an error toast, not a silent button", async () => {
    vi.mocked(applications.stepUpForOwnerInviteAction).mockResolvedValue({
      ok: true,
      data: { confirmed: true },
    });
    render(<ResendOwnerInvite applicationId="a1" />);
    fireEvent.click(screen.getByTestId("owner-invite-resend"));
    await stepUp("owner-invite-step-up");
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(UNREACHABLE, "error");
    });
    expect(applications.resendOwnerInviteAction).toHaveBeenCalledWith({ applicationId: "a1" });
    expect(screen.queryByTestId("owner-invite-step-up-code")).toBeNull();
    expect(screen.getByTestId("owner-invite-resend")).toBeEnabled();
  });

  it("[P2-16] step-up: the code dialog shows the unreachable message and never runs the follow-up", async () => {
    render(review());
    fireEvent.click(screen.getByTestId("activation-submit"));
    fireEvent.change(await screen.findByTestId("step-up-code"), { target: { value: "123456" } });
    const before = calls(applications.activateApplicationAction);
    fireEvent.click(screen.getByTestId("step-up-confirm"));
    expect(await screen.findByText(UNREACHABLE)).toBeInTheDocument();
    expect(calls(applications.activateApplicationAction)).toBe(before);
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

/** How many times a mocked action has been called (a follow-up that must not run). */
const calls = (fn: unknown): number => vi.mocked(fn as () => unknown).mock.calls.length;

const offline = (): void => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
};
const REASON = "Repeated abuse reported by the shop.";
const typeInto = (testId: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
};
const stepUp = async (prefix: string): Promise<void> => {
  fireEvent.change(await screen.findByTestId(`${prefix}-code`), { target: { value: "123456" } });
  fireEvent.click(screen.getByTestId(`${prefix}-confirm`));
};

/**
 * P2-C close QA (HIGH): offline, every admin server-action call in the P2-12..P2-15 screens said nothing and raised an
 * unhandled "Failed to fetch". Each now shows the offline message where its form shows errors, no rejection escapes,
 * and the button is usable again.
 */
describe("[P2-12] admin actions say so when offline (P2-C close QA)", () => {
  it("[P2-12] Team: inviting an admin offline shows the message in the invite dialog", async () => {
    offline();
    render(<TeamBoard members={[]} invites={[]} />);
    fireEvent.click(screen.getByTestId("team-invite-open"));
    typeInto("team-invite-email", "new.admin@example.co.uk");
    fireEvent.click(screen.getByTestId("team-invite-confirm"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("team-invite-confirm")).toBeEnabled();
  });

  it("[P2-12] Shops: suspending offline keeps the reason and shows the message", async () => {
    offline();
    render(
      <ShopActions
        shopId="s1"
        shopName="Brew & Bloom"
        shopCode="ABC123"
        canViewAs
        canSuspend
        canRestore={false}
        canClose={false}
      />,
    );
    fireEvent.click(screen.getByTestId("shop-suspend"));
    typeInto("suspend-reason", REASON);
    fireEvent.click(screen.getByTestId("suspend-confirm"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("suspend-reason")).toHaveValue(REASON);
    expect(screen.getByTestId("suspend-confirm")).toBeEnabled();
  });

  it("[P2-12] Shops: View as offline says so and the button works again", async () => {
    offline();
    render(
      <ShopActions
        shopId="s1"
        shopName="Brew & Bloom"
        shopCode="ABC123"
        canViewAs
        canSuspend={false}
        canRestore={false}
        canClose={false}
      />,
    );
    fireEvent.click(screen.getByTestId("view-as-start"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(OFFLINE, "error");
    });
    expect(screen.getByTestId("view-as-start")).toBeEnabled();
  });

  it("[P2-12] Plans: issuing a credit note offline shows the message on the form", async () => {
    offline();
    render(
      <CreditNoteButton
        invoice={{
          id: "i1",
          number: "INV-2026-00001",
          shop: "Brew",
          amount: "£19.00",
          currency: "GBP",
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("credit-note-open"));
    typeInto("credit-note-amount", "19.00");
    typeInto("credit-note-reason", "Wrong amount charged");
    fireEvent.click(screen.getByTestId("credit-note-confirm"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("credit-note-confirm")).toBeEnabled();
  });

  it("[P2-16] Plans: the credit note step-up offline shows the message in the code dialog, nothing issued", async () => {
    offline();
    vi.mocked(creditNotes.issueCreditNoteAction).mockResolvedValue({
      ok: false,
      error: { code: "MFA_REQUIRED", message: "Confirm it's you." },
    });
    render(
      <CreditNoteButton
        invoice={{
          id: "i1",
          number: "INV-2026-00001",
          shop: "Brew",
          amount: "£19.00",
          currency: "GBP",
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("credit-note-open"));
    typeInto("credit-note-amount", "19.00");
    typeInto("credit-note-reason", "Wrong amount charged");
    fireEvent.click(screen.getByTestId("credit-note-confirm"));
    await screen.findByTestId("credit-note-step-up-code");
    const before = calls(creditNotes.issueCreditNoteAction);
    await stepUp("credit-note-step-up");
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(calls(creditNotes.issueCreditNoteAction)).toBe(before);
  });

  it("[P2-16] Plans: a credit note whose answer is lost online says to check the list before retrying", async () => {
    render(
      <CreditNoteButton
        invoice={{
          id: "i1",
          number: "INV-2026-00001",
          shop: "Brew",
          amount: "£19.00",
          currency: "GBP",
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("credit-note-open"));
    typeInto("credit-note-amount", "19.00");
    typeInto("credit-note-reason", "Wrong amount charged");
    fireEvent.click(screen.getByTestId("credit-note-confirm"));
    expect(await screen.findByText(CREDIT_NOTE_UNCONFIRMED)).toBeInTheDocument();
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
  });

  it("[P2-13] Customers: a search offline says so and Search works again", async () => {
    offline();
    render(<CustomersLookup />);
    typeInto("customers-search", "Jane");
    fireEvent.click(screen.getByTestId("customers-apply"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(OFFLINE, "error");
    });
    expect(screen.getByTestId("customers-apply")).toBeEnabled();
  });

  it("[P2-13] Customers: blocking offline keeps the reason and shows the message", async () => {
    offline();
    render(<CustomerBlockActions userId="u1" name="Jane" blocked={false} />);
    fireEvent.click(screen.getByTestId("customer-block"));
    typeInto("block-reason", REASON);
    fireEvent.click(screen.getByTestId("block-confirm"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("block-confirm")).toBeEnabled();
  });

  it("[P2-13] Customers: a data export request offline shows the message in its dialog", async () => {
    offline();
    render(
      <CustomerDataActions
        userId="u1"
        name="Jane"
        confirmWith={{ kind: "member", value: "ABC123" }}
        exportOpen={false}
        deletionOpen={false}
        canErase={false}
      />,
    );
    fireEvent.click(screen.getByTestId("customer-export"));
    fireEvent.click(await screen.findByTestId("export-confirm"));
    expect(await screen.findByTestId("export-error")).toHaveTextContent(OFFLINE);
    expect(screen.getByTestId("export-confirm")).toBeEnabled();
  });

  it("[P2-13] Customers: cancelling a recovery offline shows the message in its dialog", async () => {
    offline();
    render(
      <CustomerRecoveryActions
        recoveryId="r1"
        status="open"
        approvable={false}
        approveNote={null}
      />,
    );
    fireEvent.click(screen.getByTestId("recovery-cancel"));
    const dialogs = await screen.findAllByTestId("recovery-cancel-confirm");
    fireEvent.click(dialogs[0] as HTMLElement);
    expect(await screen.findByTestId("recovery-cancel-error")).toHaveTextContent(OFFLINE);
  });

  it("[P2-13] Customers: opening a recovery offline shows the message on the form", async () => {
    offline();
    vi.mocked(customers.findRecoveryShopsAction).mockResolvedValue({
      ok: true,
      data: [{ id: "s1", name: "Brew & Bloom", code: "ABC123" }] as never,
    });
    render(<OpenRecovery />);
    fireEvent.click(screen.getByTestId("recovery-open"));
    typeInto("recovery-member-id", "ABC123");
    typeInto("recovery-phone", "07700900123");
    typeInto("recovery-shop-search", "Brew");
    fireEvent.click(screen.getByTestId("recovery-shop-find"));
    typeInto("recovery-new-email", "jane.new@example.co.uk");
    await waitFor(() => {
      expect(customers.findRecoveryShopsAction).toHaveBeenCalled();
    });
    fireEvent.click(screen.getByTestId("recovery-open-submit"));
    expect(await screen.findByTestId("recovery-open-error")).toHaveTextContent(OFFLINE);
    expect(screen.getByTestId("recovery-open-submit")).toBeEnabled();
  });

  it("[P2-13] Customers: finding the recovery shop offline shows the message on the shop field", async () => {
    offline();
    render(<OpenRecovery />);
    fireEvent.click(screen.getByTestId("recovery-open"));
    typeInto("recovery-shop-search", "Brew");
    fireEvent.click(screen.getByTestId("recovery-shop-find"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("recovery-shop-find")).toBeEnabled();
  });

  it("[P2-14] Offers: removing an offer offline keeps the reason and shows the message", async () => {
    offline();
    render(<RemoveOffer offerId="o1" title="Free cake" />);
    fireEvent.click(screen.getByTestId("offer-remove"));
    const reasons = await screen.findAllByTestId("offer-remove-reason");
    fireEvent.change(reasons[0] as HTMLElement, { target: { value: REASON } });
    fireEvent.click(screen.getByTestId("offer-remove-confirm"));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
  });

  it("[P2-16] Award cap: the step-up offline shows the message in the code dialog, nothing saved", async () => {
    offline();
    render(<AwardCapCard cap={{ pence: 5000, gold: 10, stored: true }} editable />);
    typeInto("award-cap-pence", "60.00");
    fireEvent.click(screen.getByTestId("award-cap-save"));
    await screen.findByTestId("award-cap-step-up-code");
    const before = calls(content.setAwardCapAction);
    await stepUp("award-cap-step-up");
    await screen.findByText(OFFLINE);
    expect(calls(content.setAwardCapAction)).toBe(before);
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("award-cap-step-up-confirm")).toBeEnabled();
  });

  it("[P2-16] Audit: the export step-up offline shows the message, Confirm works again, nothing exported", async () => {
    offline();
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(() => undefined);
    render(<AuditExport params={[["from", "2026-12-01"]]} tooLong={false} />);
    fireEvent.click(screen.getByTestId("audit-export"));
    await stepUp("audit-export-step-up");
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByTestId("audit-export-step-up-code")).toHaveValue("123456");
    expect(screen.getByTestId("audit-export-step-up-confirm")).toBeEnabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("[P2-16] a step-up whose follow-up fails with a bug (not the network) reports it and says so plainly", async () => {
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    const bug = new Error("render failed");
    render(
      <StepUpDialog
        open
        description="Confirm"
        confirm="Confirm"
        testId="bug-step-up"
        verify={() => Promise.resolve({ ok: true, data: { confirmed: true } })}
        onClose={() => undefined}
        onConfirmed={() => Promise.reject(bug)}
      />,
    );
    await stepUp("bug-step-up");
    expect(await screen.findByText(UNEXPECTED_ERROR_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
    expect(reported).toHaveBeenCalledWith(bug);
    vi.unstubAllGlobals();
  });

  it("[P2-16] a session that ended during a step-up offers a Sign in link back to this page", async () => {
    render(
      <StepUpDialog
        open
        description="Confirm"
        confirm="Confirm"
        testId="gone-step-up"
        verify={() =>
          Promise.resolve({
            ok: false,
            error: { code: "UNAUTHENTICATED", message: "Please sign in to continue." },
          })
        }
        onClose={() => undefined}
        onConfirmed={() => Promise.resolve()}
      />,
    );
    await stepUp("gone-step-up");
    expect(await screen.findByTestId("gone-step-up-signed-out")).toHaveTextContent(
      "Please sign in to continue.",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/staff/sign-in?returnTo=%2Fadmin%2Faudit",
    );
    expect(screen.queryByTestId("gone-step-up-confirm")).toBeNull();
  });

  it("[P2-13] a step-up whose follow-up send is lost shows the message in the code dialog", async () => {
    offline();
    vi.mocked(customers.eraseCustomerAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "MFA_REQUIRED", message: "Confirm it's you." },
    });
    vi.mocked(customers.stepUpForEraseAction).mockResolvedValue({
      ok: true,
      data: { confirmed: true },
    } as never);
    render(
      <CustomerDataActions
        userId="u1"
        name="Jane"
        confirmWith={{ kind: "member", value: "ABC123" }}
        exportOpen={false}
        deletionOpen
        canErase
      />,
    );
    fireEvent.click(screen.getByTestId("customer-erase"));
    typeInto("erase-code", "ABC123");
    fireEvent.click(screen.getByTestId("erase-confirm"));
    await stepUp("erase-step-up");
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(customers.eraseCustomerAction).toHaveBeenCalledTimes(2);
    // The code was used: the field is empty and ready for the next one, the button not left loading.
    expect(screen.getByTestId("erase-step-up-code")).toHaveValue("");
    expect(screen.getByTestId("erase-step-up-confirm")).not.toHaveAttribute("aria-disabled");
  });
});
