// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Currency } from "@/lib/money";
import { NO_PLAN_PRICES, type PlanPrices } from "@/lib/plan-prices";

/**
 * IC-5 step E2 (docs/plans/countries.md release 2, M1): every admin billing form names the shop's currency, reads the
 * amount in it, and sends which one it showed, so an old page can't turn £299 into SAR 299.
 */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("./plans/actions", () => ({ recordRenewalAction: vi.fn() }));
vi.mock("./plans/credit-note-actions", () => ({
  issueCreditNoteAction: vi.fn(),
  stepUpForCreditNoteAction: vi.fn(),
}));
vi.mock("./featured/actions", () => ({ recordFeaturedPaymentAction: vi.fn() }));
vi.mock("./applications/actions", () => ({
  activateApplicationAction: vi.fn(),
  rejectApplicationAction: vi.fn(),
  stepUpForActivationAction: vi.fn(),
}));

const { recordRenewalAction } = await import("./plans/actions");
const { issueCreditNoteAction } = await import("./plans/credit-note-actions");
const { recordFeaturedPaymentAction } = await import("./featured/actions");
const { activateApplicationAction, stepUpForActivationAction } =
  await import("./applications/actions");
const { RenewalDialog } = await import("./plans/RenewalDialog");
const { CreditNoteButton } = await import("./plans/CreditNotes");
const { PaymentDialog } = await import("./featured/PaymentDialog");
const { ApplicationReview } = await import("./applications/ApplicationReview");

const refused = { ok: false, error: { code: "VALIDATION", message: "No." } } as const;
const type = (testId: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
};

beforeEach(() => {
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
    this.removeAttribute("open");
  };
  vi.mocked(recordRenewalAction).mockResolvedValue(refused);
  vi.mocked(issueCreditNoteAction).mockResolvedValue(refused);
  vi.mocked(recordFeaturedPaymentAction).mockResolvedValue(refused);
  vi.mocked(activateApplicationAction).mockResolvedValue(refused);
  vi.mocked(stepUpForActivationAction).mockResolvedValue({
    ok: true,
    data: { confirmed: true },
  } as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** What an admin owner has saved for Saudi Arabia: a month and lifetime. */
const SAVED: PlanPrices = { ...NO_PLAN_PRICES, SAR: { monthly: 9_500, lifetime: 149_900 } };

const renewal = (currency: Currency, prices = NO_PLAN_PRICES): void => {
  render(
    <RenewalDialog
      plan={{
        shopId: "s1",
        shop: "Qahwa",
        code: "QAH-001",
        currency,
        type: "monthly",
        starts: "1 Dec 2026",
        expires: "1 Jan 2027",
        expiresOn: "2027-01-01",
        standing: { tone: "open", label: "Active" },
        renewable: true,
      }}
      prices={prices}
      today="2026-12-29"
      onClose={() => {}}
      onDone={() => {}}
    />,
  );
};

describe("[IC-5] admin billing forms in the shop's currency", () => {
  it("[IC-5] a renewal abroad: no pound sign or pound price, refused in words, sent with its currency", async () => {
    renewal("SAR");
    expect(screen.getByLabelText("Amount paid (SAR)")).toHaveValue("");
    expect(document.body.textContent).not.toContain("£");
    type("renewal-amount", "£299");
    fireEvent.submit(screen.getByTestId("renewal-dialog"));
    expect(
      await screen.findByText("Enter the amount paid in Saudi riyals, like 95.00."),
    ).toBeInTheDocument();
    expect(recordRenewalAction).not.toHaveBeenCalled();
    type("renewal-amount", "SAR 1,250.5");
    // Another number of months never wipes an amount typed where no price is set.
    type("renewal-months", "3");
    expect(screen.getByTestId("renewal-amount")).toHaveValue("SAR 1,250.5");
    fireEvent.submit(screen.getByTestId("renewal-dialog"));
    await waitFor(() => {
      expect(recordRenewalAction).toHaveBeenCalledWith(
        expect.objectContaining({
          months: 3,
          payment: expect.objectContaining({
            amountPence: 125_050,
            shownCurrency: "SAR",
          }) as unknown,
        }),
      );
    });
  });

  it("[IC-5] a UK renewal opens with the listed price, times the months, as before", () => {
    renewal("GBP");
    expect(screen.getByLabelText("Amount paid (£)")).toHaveValue("19.00");
    type("renewal-months", "3");
    expect(screen.getByTestId("renewal-amount")).toHaveValue("57.00");
  });

  it("[IC-5] a renewal abroad opens with the saved price, times the months", () => {
    renewal("SAR", SAVED);
    expect(screen.getByLabelText("Amount paid (SAR)")).toHaveValue("95.00");
    type("renewal-months", "3");
    expect(screen.getByTestId("renewal-amount")).toHaveValue("285.00");
    cleanup();
    renewal("PKR", SAVED);
    expect(screen.getByLabelText("Amount paid (PKR)")).toHaveValue("");
  });

  it("[IC-5] a credit note is in its invoice's currency", async () => {
    render(
      <CreditNoteButton
        invoice={{
          id: "i1",
          number: "MOZ-000009",
          shop: "Chai",
          amount: "₹1,999.00",
          currency: "INR",
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("credit-note-open"));
    expect(screen.getByLabelText("Amount to credit (₹)")).toBeInTheDocument();
    type("credit-note-amount", "₹ 100");
    type("credit-note-reason", "Wrong amount charged");
    fireEvent.click(screen.getByTestId("credit-note-confirm"));
    await waitFor(() => {
      expect(issueCreditNoteAction).toHaveBeenCalledWith({
        invoiceId: "i1",
        amountPence: 10_000,
        reason: "Wrong amount charged",
        shownCurrency: "INR",
      });
    });
  });

  it("[IC-5] a Featured payment is in the shop's currency", async () => {
    render(
      <PaymentDialog
        slot={{
          id: "f1",
          shop: "Karahi",
          code: "KAR-001",
          country: "Pakistan",
          currency: "PKR",
          startsAt: "2026-12-07T09:00:00.000Z",
          endsAt: "2026-12-13T10:00:00.000Z",
          when: "7 Dec 2026",
          phase: "running",
          phaseLabel: "Running",
          tone: "open",
          payment: null,
          canMove: true,
          canCancel: true,
          canPay: true,
        }}
        today="2026-12-29"
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    expect(screen.getByLabelText("Amount paid (PKR)")).toBeInTheDocument();
    type("featured-pay-amount", "24000");
    fireEvent.submit(screen.getByTestId("featured-pay-dialog"));
    await waitFor(() => {
      expect(recordFeaturedPaymentAction).toHaveBeenCalledWith({
        slotId: "f1",
        payment: expect.objectContaining({
          amountPence: 2_400_000,
          shownCurrency: "PKR",
        }) as unknown,
      });
    });
  });

  const activation = (prices: PlanPrices, currency: Currency = "SAR"): void => {
    render(
      <ApplicationReview
        applicationId="a1"
        businessName="Qahwa"
        appliedPlan="monthly"
        currency={currency}
        prices={prices}
        template="cafe"
        today="2026-12-29"
        canActivate
        canReject={false}
        settingsReady
        canEditSettings={false}
        details={null}
        notes={null}
      />,
    );
  };

  it("[IC-5] an activation abroad opens with the plan's saved price, also after a change of plan", () => {
    activation(SAVED);
    expect(screen.getByLabelText("Amount paid (SAR)")).toHaveValue("95.00");
    fireEvent.click(screen.getByRole("radio", { name: "Lifetime" }));
    expect(screen.getByTestId("activation-amount")).toHaveValue("1499.00");
  });

  it("[IC-5] an activation abroad without a saved price opens empty, never in pounds, also after a change of plan", () => {
    activation(NO_PLAN_PRICES);
    expect(screen.getByLabelText("Amount paid (SAR)")).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: "Lifetime" }));
    expect(screen.getByTestId("activation-amount")).toHaveValue("");
    expect(document.body.textContent).not.toContain("£");
    type("activation-amount", "£299");
    fireEvent.click(screen.getByTestId("activation-submit"));
    expect(
      screen.getByText("Enter the amount paid in Saudi riyals, like 95.00."),
    ).toBeInTheDocument();
  });

  it("[IC-5] an activation abroad takes the shop's tax number and shows a refusal on it; the UK form has none", async () => {
    const message = "Enter a tax number of 5 to 20 letters, digits or hyphens.";
    vi.mocked(activateApplicationAction).mockResolvedValue({
      ok: false,
      error: { code: "VALIDATION", message, fieldErrors: { taxNumber: [message] } },
    } as never);
    activation(SAVED);
    type("activation-tax-number", "12_4");
    fireEvent.click(screen.getByTestId("activation-submit"));
    type("step-up-code", "123456");
    fireEvent.click(screen.getByTestId("step-up-confirm"));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(activateApplicationAction).toHaveBeenCalledWith(
      expect.objectContaining({ taxNumber: "12_4" }),
    );
    cleanup();
    activation(NO_PLAN_PRICES, "GBP");
    expect(screen.queryByTestId("activation-tax-number")).toBeNull();
  });
});
