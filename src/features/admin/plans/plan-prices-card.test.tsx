// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_PLAN_PRICES, type PlanPrices } from "@/lib/plan-prices";

const refresh = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/ui/Toast", () => ({ toast }));
vi.mock("./actions", () => ({ savePlanPricesAction: vi.fn() }));

const { savePlanPricesAction } = await import("./actions");
const { PlanPricesCard } = await import("./PlanPricesCard");

const SAVED: PlanPrices = { ...NO_PLAN_PRICES, SAR: { monthly: 9_500, lifetime: 149_900 } };
const type = (id: string, value: string): void => {
  fireEvent.change(screen.getByTestId(`plan-price-${id}`), { target: { value } });
};
const save = (): void => {
  fireEvent.submit(screen.getByTestId("plan-prices-form"));
};

beforeEach(() => {
  vi.mocked(savePlanPricesAction).mockResolvedValue({ ok: true, data: { saved: true } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** IC-5, docs/plans/countries.md release 2, step F: "Prices outside the UK" on Plans & payments. */
describe("[IC-5] the prices outside the UK card", () => {
  it("[IC-5] the owner sees the saved prices, changes one, empties one, and the whole card is sent", async () => {
    render(<PlanPricesCard prices={SAVED} canEdit />);
    expect(screen.getByLabelText("Saudi Arabia, monthly (SAR)")).toHaveValue("95.00");
    expect(screen.getByLabelText("India, lifetime (₹)")).toHaveValue("");
    type("SAR-monthly", "SAR 1,250.5");
    type("SAR-lifetime", "  ");
    type("INR-lifetime", "₹29,999");
    save();
    await waitFor(() => {
      expect(savePlanPricesAction).toHaveBeenCalledWith({
        SAR: { monthly: 125_050, lifetime: null },
        INR: { monthly: null, lifetime: 2_999_900 },
        PKR: { monthly: null, lifetime: null },
        expected: SAVED,
      });
    });
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith("Prices saved.", "success");
    });
    expect(refresh).toHaveBeenCalled();
    // The next save starts from what was just saved.
    type("PKR-monthly", "70");
    save();
    await waitFor(() => {
      expect(savePlanPricesAction).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(savePlanPricesAction).mock.lastCall?.[0]).toMatchObject({
      PKR: { monthly: 7_000, lifetime: null },
      expected: { SAR: { monthly: 125_050, lifetime: null }, PKR: { monthly: null } },
    });
  });

  it("[P5-14] prices changed elsewhere: the refusal is shown, what was typed and the old base stay", async () => {
    const message = "The prices were changed somewhere else.";
    vi.mocked(savePlanPricesAction).mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message },
    });
    render(<PlanPricesCard prices={SAVED} canEdit />);
    type("SAR-monthly", "99");
    save();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByTestId("plan-price-SAR-monthly")).toHaveValue("99");
    save();
    await waitFor(() => {
      expect(savePlanPricesAction).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(savePlanPricesAction).mock.lastCall?.[0]).toMatchObject({ expected: SAVED });
  });

  it("[IC-5] pounds, zero, words and one over the limit are refused on their own fields, nothing is sent", () => {
    render(<PlanPricesCard prices={SAVED} canEdit />);
    type("SAR-monthly", "£95");
    type("SAR-lifetime", "500,000.01");
    type("INR-monthly", "0");
    type("PKR-monthly", "soon");
    save();
    expect(savePlanPricesAction).not.toHaveBeenCalled();
    for (const id of ["SAR-monthly", "SAR-lifetime", "INR-monthly", "PKR-monthly"]) {
      expect(screen.getByTestId(`plan-price-${id}`)).toHaveAttribute("aria-invalid", "true");
    }
    expect(screen.getByTestId("plan-price-PKR-lifetime")).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(
      screen.getAllByText("Enter a price up to SAR 500,000, like 95.00, or leave it empty."),
    ).toHaveLength(2);
  });

  it("[IC-5] a refusal by the server lands on its field, any other above the button", async () => {
    vi.mocked(savePlanPricesAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "VALIDATION", message: "No.", fieldErrors: { "SAR.monthly": ["Too much."] } },
    });
    render(<PlanPricesCard prices={SAVED} canEdit />);
    save();
    expect(await screen.findByText("Too much.")).toBeInTheDocument();
    expect(screen.queryByText("No.")).not.toBeInTheDocument();
    vi.mocked(savePlanPricesAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "FORBIDDEN", message: "Not yours." },
    });
    save();
    expect(await screen.findByText("Not yours.")).toBeInTheDocument();
    expect(screen.queryByText("Too much.")).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it("[IC-5] finance reads them, an empty one as not set, without a form", () => {
    render(<PlanPricesCard prices={SAVED} canEdit={false} />);
    expect(screen.queryByTestId("plan-prices-form")).not.toBeInTheDocument();
    const read = screen.getByTestId("plan-prices-read");
    expect(read).toHaveTextContent("Saudi Arabia, monthlySAR 95");
    expect(read).toHaveTextContent("Saudi Arabia, lifetimeSAR 1,499");
    expect(read).toHaveTextContent("Pakistan, monthlyNot set");
  });
});
