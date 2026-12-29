// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuickPicksCard } from "@/features/settings/QuickPicksCard";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { emptyDraft } from "./sell-model";

const actions = vi.hoisted(() => ({ createListingAction: vi.fn(), editListingAction: vi.fn() }));
vi.mock("./actions", () => actions);
vi.mock("@/features/settings/actions", () => ({ saveQuickPicksAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/sell",
}));

const { SellForm } = await import("./SellForm");
const show = () =>
  render(
    <SellForm
      categories={MARKETPLACE_CATEGORIES_DEFAULT}
      initial={{ ...emptyDraft(), title: "Road bike", price: "120" }}
      now={Date.now()}
    />,
  );

beforeEach(() => {
  actions.createListingAction.mockReset().mockResolvedValue({
    ok: false,
    error: { code: "VALIDATION", message: "No", fieldErrors: { currency: ["Choose again."] } },
  });
});

describe("[DI-03] currencies on the sell form and the quick picks", () => {
  it("[IC-4] the Market is in pounds: no currency field and nothing extra is sent", async () => {
    show();
    expect(screen.queryByTestId("sell-currency")).toBeNull();
    expect(screen.getByLabelText("Price (£)")).toBeTruthy();
    fireEvent.submit(screen.getByTestId("sell-form"));
    await waitFor(() => {
      expect(actions.createListingAction).toHaveBeenCalledOnce();
    });
    expect(actions.createListingAction.mock.calls[0]?.[0]).not.toHaveProperty("currency");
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
});
