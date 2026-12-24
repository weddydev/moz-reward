// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/admin/content",
}));
vi.mock("./actions", () => ({}));

// jsdom has no matchMedia: the step-up dialog's motion check.
window.matchMedia = (query: string): MediaQueryList =>
  ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }) as unknown as MediaQueryList;

const { AwardCapCard } = await import("./AwardCapCard");

it.each([true, false])(
  "[P5-14] says what the cap is at a shop outside the UK (editable: %s)",
  (editable) => {
    render(<AwardCapCard cap={{ pence: 50_000, gold: 500, stored: true }} editable={editable} />);
    expect(screen.getByTestId("award-cap-value")).toHaveTextContent("£500.00 and 500 gold");
    expect(screen.getByTestId("award-cap-abroad").textContent).toBe(
      "SAR\u00a02,500, ₹50,000 or PKR\u00a0100,000",
    );
  },
);
