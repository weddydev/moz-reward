// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { JoinForm } from "./JoinForm";
import { JoinResult } from "./JoinResult";

vi.mock("./actions", () => ({
  findJoinPostcodeAction: vi.fn(),
  submitApplicationAction: vi.fn(),
}));
vi.mock("@/components/security/Turnstile", () => ({ Turnstile: () => null }));

/**
 * P2-B close QA: on slow 3G the /join Submit sat at the dimmed disabled look for ~4 s before hydration. DR-M2's rule
 * (a hydrating lock never dims) keys on `data-hydrating`, which the join button didn't carry.
 */
describe("[P2-08] /join before and after hydration (P2-B close QA)", () => {
  it("[P2-08] the server HTML's disabled Submit is marked data-hydrating, so it keeps full strength", () => {
    const button = renderToString(<JoinForm termsVersion="2026-12-13" />).match(
      /<button[^>]*data-testid="join-submit"[^>]*>/,
    )?.[0];
    expect(button).toContain("disabled");
    expect(button).toContain('data-hydrating=""');
  });

  it("[P2-08] once hydrated the Submit is enabled and carries no marker", () => {
    render(<JoinForm termsVersion="2026-12-13" />);
    expect(screen.getByTestId("join-submit")).toBeEnabled();
    expect(screen.getByTestId("join-submit")).not.toHaveAttribute("data-hydrating");
  });

  it("[P2-08] the answer's email wraps only where it must, never mid-word (no break-all)", () => {
    render(<JoinResult status="received" email="qa-join@test.moz.invalid" />);
    const email = screen.getByText("qa-join@test.moz.invalid");
    expect(email).not.toHaveClass("break-all");
    expect(email).toHaveClass("wrap-anywhere");
  });
});

it("[IC-4] outside the UK the terms box also says 18 or over, and a tick for other words is taken back", () => {
  // jsdom: the pin map that opens outside the UK only needs it to exist.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  render(<JoinForm termsVersion="2026-12-13" countries={["GB", "SA"]} />);
  const terms = screen.getByTestId("join-terms");
  expect(terms).toHaveAccessibleName(/^I agree to the Moz Rewards Shop Terms/);
  fireEvent.click(terms);
  expect(terms).toBeChecked();
  fireEvent.change(screen.getByTestId("join-country"), { target: { value: "SA" } });
  expect(terms).toHaveAccessibleName(
    "I am 18 or over and agree to the Moz Rewards Shop Terms and Privacy Policy. *",
  );
  expect(terms).not.toBeChecked();
});

it("[IC-5] the plan cards follow the chosen country, and the plan picked stays picked", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const prices = { ...NO_PLAN_PRICES, SAR: { monthly: 9_500, lifetime: 149_900 } };
  render(<JoinForm termsVersion="2026-12-13" countries={["GB", "SA", "PK"]} prices={prices} />);
  const lifetime = screen.getByTestId("join-plan-lifetime");
  expect(lifetime).toHaveTextContent("£299");
  fireEvent.click(screen.getByRole("radio", { name: /Lifetime/ }));
  fireEvent.change(screen.getByTestId("join-country"), { target: { value: "SA" } });
  expect(lifetime).toHaveTextContent("SAR 1,499 one-time");
  expect(screen.getByRole("radio", { name: /Lifetime/ })).toBeChecked();
  fireEvent.change(screen.getByTestId("join-country"), { target: { value: "PK" } });
  expect(lifetime).toHaveTextContent("Price agreed with you before you pay");
  fireEvent.change(screen.getByTestId("join-country"), { target: { value: "GB" } });
  expect(lifetime).toHaveTextContent("£299 one-time");
});
