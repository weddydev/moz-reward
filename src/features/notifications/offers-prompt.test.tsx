// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFERS_ACCEPTED_EVENT } from "@/lib/push-support";
import { LazyWalletOffersPrompt } from "./LazyWalletOffersPrompt";
import { OffersPrompt } from "./OffersPrompt";
import { ShopOffersPrompt } from "./ShopOffersPrompt";
import { WalletOffersPrompt } from "./WalletOffersPrompt";

const { accept, refresh, toast } = vi.hoisted(() => ({
  accept: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("./actions", () => ({ acceptShopMarketingAction: accept }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/ui/Toast", () => ({ toast }));

const consent = {
  version: "2026-11-17",
  question: "Get offers and news from Bean & Leaf?",
  details: "We'll send them in the app only.",
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("WalletOffersPrompt", () => {
  const shop = { shopId: "s1", name: "Bean & Leaf", consent };
  const card = () => screen.queryByTestId("wallet-offers-prompt");

  it("[P3-07] one shop's card with the full wording; Not now sends it away on this device", () => {
    const { unmount } = render(<WalletOffersPrompt shop={shop} />);
    expect(card()).toHaveTextContent(consent.question);
    expect(card()).toHaveTextContent(consent.details);
    fireEvent.click(screen.getByTestId("wallet-offers-prompt-not-now"));
    expect(card()).toBeNull();
    expect(accept).not.toHaveBeenCalled();
    unmount();
    render(<WalletOffersPrompt shop={shop} />);
    expect(card()).toBeNull();
  });

  it("[P3-07] after a yes the page hears it, and the next shop isn't asked about on the same visit", async () => {
    accept.mockResolvedValue({ ok: true, data: { optedIn: true, changed: true } });
    const heard = vi.fn();
    window.addEventListener(OFFERS_ACCEPTED_EVENT, heard);
    const { rerender } = render(<WalletOffersPrompt shop={shop} />);
    fireEvent.click(screen.getByTestId("wallet-offers-prompt-accept"));
    await waitFor(() => {
      expect(card()).toBeNull();
    });
    rerender(<WalletOffersPrompt shop={{ ...shop, shopId: "s2", name: "Second" }} />);
    expect(card()).toBeNull();
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(OFFERS_ACCEPTED_EVENT, heard);
  });

  it("[P3-07] the Wallet fetches the card's code only when there is a shop to ask about", async () => {
    const { container } = render(<LazyWalletOffersPrompt shop={null} />);
    expect(container.innerHTML).toBe("");
    render(<LazyWalletOffersPrompt shop={shop} />);
    expect(await screen.findByTestId("wallet-offers-prompt")).toHaveTextContent(consent.question);
  });

  it("[P3-07] no shop to ask about: nothing", () => {
    render(<WalletOffersPrompt shop={null} />);
    expect(card()).toBeNull();
  });
});

describe("[P5-14] W6: ShopOffersPrompt straight after joining", () => {
  const prompt = (justJoined: boolean) => (
    <ShopOffersPrompt
      shopId="s1"
      shopName="Bean & Leaf"
      consent={consent}
      justJoined={justJoined}
    />
  );
  const card = () => screen.queryByTestId("shop-offers-prompt");

  it("doesn't ask again while the page stays open, also once its data is fetched without the welcome", () => {
    const { container, rerender } = render(prompt(true));
    expect(container).toBeEmptyDOMElement();
    rerender(prompt(false));
    expect(container).toBeEmptyDOMElement();
    expect(accept).not.toHaveBeenCalled();
  });

  it("a join from the shop page itself: the card goes when the welcome comes, and stays away", () => {
    const { rerender } = render(prompt(false));
    rerender(prompt(true));
    expect(card()).toBeNull();
    rerender(prompt(false));
    expect(card()).toBeNull();
  });

  it("asks on the next visit", () => {
    render(prompt(true)).unmount();
    render(prompt(false));
    expect(card()).toHaveTextContent(consent.question);
  });
});

describe("OffersPrompt", () => {
  it("[P3-07] shows the wording the server rendered and sends that wording's version with the tap (fix-qa-1212)", async () => {
    accept.mockResolvedValue({ ok: true, data: { optedIn: true, changed: true } });
    render(<OffersPrompt shopId="s1" shopName="Bean & Leaf" consent={consent} />);
    expect(screen.getByText(consent.question)).toBeInTheDocument();
    expect(screen.getByText(consent.details)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("offers-prompt-accept"));
    await waitFor(() => {
      expect(screen.queryByTestId("offers-prompt")).toBeNull();
    });
    expect(accept).toHaveBeenCalledWith({ shopId: "s1", consentVersion: "2026-11-17" });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("[P3-07] a stale wording (CONFLICT) keeps the card, says why and fetches the current wording, as the join sheet does", async () => {
    accept.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message: "The wording of this question has just changed." },
    });
    render(<OffersPrompt shopId="s1" shopName="Bean & Leaf" consent={consent} />);
    fireEvent.click(screen.getByTestId("offers-prompt-accept"));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(toast).toHaveBeenCalledWith("The wording of this question has just changed.", "error");
    expect(screen.getByTestId("offers-prompt")).toBeInTheDocument();
    expect(screen.getByTestId("offers-prompt-accept")).not.toBeDisabled();
  });
});
