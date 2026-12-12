// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OffersPrompt } from "./OffersPrompt";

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
  vi.clearAllMocks();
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
