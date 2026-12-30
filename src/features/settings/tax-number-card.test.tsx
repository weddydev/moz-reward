// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => "/dashboard/settings",
}));
const saveBusinessAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ saveBusinessAction }));

const { TaxNumberCard } = await import("./TaxNumberCard");
const { BusinessCard } = await import("./BusinessCard");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
/** By role: the card itself is also labelled "Tax number". */
const field = (): HTMLElement => screen.getByRole("textbox", { name: "Tax number" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const press = async (testId: string): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    await Promise.resolve();
  });
};

describe("[IC-5] the tax number card (a shop outside the UK)", () => {
  it("[IC-5] sends the number for its shop and then shows it as it is stored; empty clears it", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, data: { hasNumber: true } });
    render(<TaxNumberCard shopId={SHOP} initial="" save={save} />);
    fireEvent.change(field(), { target: { value: " 27aapfu 0939f1zv" } });
    await press("settings-tax-number-save");
    expect(save).toHaveBeenCalledWith({ shopId: SHOP, taxNumber: " 27aapfu 0939f1zv" });
    expect(field()).toHaveValue("27AAPFU0939F1ZV");
    fireEvent.change(field(), { target: { value: "" } });
    await press("settings-tax-number-save");
    expect(save).toHaveBeenLastCalledWith({ shopId: SHOP, taxNumber: "" });
  });

  it("[IC-5] a refusal stands on the field and keeps what was typed", async () => {
    const message = "Enter a tax number of 5 to 20 letters, digits or hyphens.";
    const save = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "VALIDATION", message, fieldErrors: { taxNumber: [message] } },
    });
    render(<TaxNumberCard shopId={SHOP} initial="300-123456789" save={save} />);
    fireEvent.change(field(), { target: { value: "12_4" } });
    await press("settings-tax-number-save");
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(field()).toHaveValue("12_4");
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("[IC-5] the tax number card of a restricted shop (locked)", () => {
  it("[IC-5] nothing can be typed or saved, but the number can be removed", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, data: { hasNumber: false } });
    render(<TaxNumberCard shopId={SHOP} initial="27AAPFU0939F1ZV" save={save} locked />);
    expect(field()).toBeDisabled();
    expect(screen.queryByTestId("settings-tax-number-save")).toBeNull();
    await press("settings-tax-number-remove");
    expect(save).toHaveBeenCalledExactlyOnceWith({ shopId: SHOP, taxNumber: "" });
    expect(field()).toHaveValue("");
    expect(screen.queryByTestId("settings-tax-number-remove")).toBeNull();
  });

  it("[IC-5] a refused removal keeps the number and the button", async () => {
    const save = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { code: "INTERNAL", message: "Try again." } });
    render(<TaxNumberCard shopId={SHOP} initial="27AAPFU0939F1ZV" save={save} locked />);
    await press("settings-tax-number-remove");
    expect(field()).toHaveValue("27AAPFU0939F1ZV");
    expect(screen.getByTestId("settings-tax-number-remove")).toBeEnabled();
  });

  it("[IC-5] without a saved number there is nothing to remove", () => {
    render(<TaxNumberCard shopId={SHOP} initial="" save={vi.fn()} locked />);
    expect(field()).toBeDisabled();
    expect(screen.queryByTestId("settings-tax-number-remove")).toBeNull();
  });
});

describe("[IC-5] Business details and the UK VAT number", () => {
  const initial = { googlePlaceId: "", vatNumber: "" };
  it("[IC-5] a UK shop has the VAT field, as before", () => {
    render(<BusinessCard shopId={SHOP} initial={initial} country="GB" />);
    expect(screen.getByLabelText("VAT number")).toBeInTheDocument();
  });

  it("[IC-5] a shop outside the UK doesn't: the field takes UK numbers only and prints on receipts", async () => {
    saveBusinessAction.mockResolvedValue({ ok: true, data: {} });
    render(<BusinessCard shopId={SHOP} initial={initial} country="IN" />);
    expect(screen.queryByLabelText("VAT number")).toBeNull();
    expect(document.body.textContent).not.toContain("VAT");
    await press("settings-business-save");
    expect(saveBusinessAction).toHaveBeenCalledWith({ shopId: SHOP, ...initial });
  });
});
