// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPicksCard } from "@/features/settings/QuickPicksCard";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { CURRENCIES } from "@/lib/money";
import { emptyDraft } from "./sell-model";

const actions = vi.hoisted(() => ({ createListingAction: vi.fn(), editListingAction: vi.fn() }));
vi.mock("./actions", () => actions);
vi.mock("@/features/settings/actions", () => ({ saveQuickPicksAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/sell",
}));

const { SellForm } = await import("./SellForm");
type Props = Parameters<typeof SellForm>[0];
const show = (over: Partial<Props> = {}) =>
  render(
    <SellForm
      categories={MARKETPLACE_CATEGORIES_DEFAULT}
      initial={{ ...emptyDraft(), title: "Road bike", price: "120" }}
      now={Date.now()}
      {...over}
    />,
  );

beforeEach(() => {
  actions.createListingAction.mockReset().mockResolvedValue({
    ok: false,
    error: { code: "VALIDATION", message: "No", fieldErrors: { currency: ["Choose again."] } },
  });
});

describe("[DI-03] the sell form's currency", () => {
  it("outside demo mode (pounds only) there is no currency field and nothing extra is sent", async () => {
    show({ currencies: ["GBP"] });
    expect(screen.queryByTestId("sell-currency")).toBeNull();
    expect(screen.getByLabelText("Price (£)")).toBeTruthy();
    fireEvent.submit(screen.getByTestId("sell-form"));
    await waitFor(() => {
      expect(actions.createListingAction).toHaveBeenCalledOnce();
    });
    expect(actions.createListingAction.mock.calls[0]?.[0]).not.toHaveProperty("currency");
  });

  it("the picked currency names the price field, fills the preview and is sent", async () => {
    show({ currencies: CURRENCIES });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "SAR" } });
    expect(screen.getByLabelText("Price (SAR)")).toBeTruthy();
    expect(screen.getByTestId("sell-preview").textContent).toMatch(/SAR\s120/);
    fireEvent.submit(screen.getByTestId("sell-form"));
    await waitFor(() => {
      expect(screen.getByText("Choose again.")).toBeTruthy();
    });
    expect(actions.createListingAction.mock.calls[0]?.[0]).toMatchObject({
      currency: "SAR",
      pricePence: 12_000,
    });
  });

  it("an edit keeps the listing's currency: named on the price, never offered as a choice", () => {
    show({
      currencies: CURRENCIES,
      edit: { listingId: "l1", version: 1 },
      initial: { ...emptyDraft(), currency: "PKR" },
    });
    expect(screen.queryByTestId("sell-currency")).toBeNull();
    expect(screen.getByLabelText("Price (PKR)")).toBeTruthy();
  });

  it("quick picks in Settings are priced in the shop's currency", () => {
    render(
      <QuickPicksCard
        shopId="s1"
        initial={[{ label: "Karak chai", pricePence: 1_200 }]}
        currency="INR"
      />,
    );
    expect(screen.getByLabelText("Price (₹)")).toBeTruthy();
  });

  it("[P5-14] an area error in the old currency's words goes when the currency changes", async () => {
    actions.createListingAction.mockResolvedValue({
      ok: false,
      error: { code: "VALIDATION", message: "No", fieldErrors: { area: ["Like Camden or NW1."] } },
    });
    show({ currencies: CURRENCIES });
    fireEvent.submit(screen.getByTestId("sell-form"));
    await screen.findByText("Like Camden or NW1.");
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "SAR" } });
    expect(screen.queryByText("Like Camden or NW1.")).toBeNull();
  });

  it("the area hint names no postcode for a price in another currency; pounds keep today's hint", () => {
    show({ currencies: CURRENCIES });
    const hint = "A town or postcode district, like Camden or NW1. Never your full address.";
    expect(screen.getByText(hint)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "SAR" } });
    expect(screen.queryByText(hint)).toBeNull();
    expect(screen.getByText("Your town or district. Never your full address.")).toBeTruthy();
    expect(screen.getByTestId("sell-form").textContent).not.toMatch(/postcode|\bUK\b/i);
  });
});
