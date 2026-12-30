// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { PlanCards } from "./PlanCards";

// The real stylesheet: jsdom cascades it, so these are the computed looks a browser gives.
beforeAll(() => {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/styles/molten.css", "utf8");
  document.head.append(style);
});

afterEach(cleanup);

const card = (plan: "monthly" | "lifetime"): HTMLElement => screen.getByTestId(`join-plan-${plan}`);

/** DR-M3 (P2-B close design review): the /join plan cards are placed Molten surfaces; the chosen one is gilded. */
describe("[P2-08] /join plan cards are placed surfaces with a gold-ringed choice (DR-M3)", () => {
  it("[P2-08] both cards are placed; only the chosen one takes the gold-ringed look, and it follows the choice", () => {
    // jsdom can't compute a var()-built multi-layer shadow, so: the rule says gold ring + ivory, and the card matches it.
    const chosen = ".m-placed.m-choice:has(:checked)";
    const rule = [...(document.styleSheets[0]?.cssRules ?? [])].find(
      (r): r is CSSStyleRule => r instanceof CSSStyleRule && r.selectorText === chosen,
    );
    expect(rule?.style.getPropertyValue("box-shadow")).toContain("0 0 0 1px var(--gold)");
    expect(rule?.style.getPropertyValue("background")).toContain("var(--ivory)");

    render(<PlanCards errorId="e" currency="GBP" prices={NO_PLAN_PRICES} />);
    for (const plan of ["monthly", "lifetime"] as const) {
      expect(card(plan)).toHaveClass("m-placed", "m-choice");
    }
    expect(card("monthly").matches(chosen)).toBe(true);
    expect(card("lifetime").matches(chosen)).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: /Lifetime/ }));
    expect(card("lifetime").matches(chosen)).toBe(true);
    expect(card("monthly").matches(chosen)).toBe(false);
  });

  it("[P2-08] the radio dot settles from 95% with a fade on the tap duration (.12s fade under reduced motion, molten.css .rm)", () => {
    render(<PlanCards errorId="e" currency="GBP" prices={NO_PLAN_PRICES} />);
    const dot = card("lifetime").querySelector("span[aria-hidden] > span");
    expect(dot).toHaveClass(
      "scale-95",
      "opacity-0",
      "duration-tap",
      "group-has-[:checked]:scale-100",
      "group-has-[:checked]:opacity-100",
    );
  });
});

describe("[IC-5] /join plan cards name the price of the chosen country", () => {
  const SAVED = { ...NO_PLAN_PRICES, SAR: { monthly: 9_500, lifetime: null } };

  it("[IC-5] the UK's cards read as before, whatever is saved for other countries", () => {
    render(<PlanCards errorId="e" currency="GBP" prices={SAVED} />);
    expect(card("monthly")).toHaveTextContent("Monthly£19 / monthFlexible, cancel anytime");
    expect(card("lifetime")).toHaveTextContent("Lifetime£299 one-timeOne payment, no monthly fees");
  });

  it("[IC-5] abroad: the saved price, or that it is agreed before paying; never pounds", () => {
    render(<PlanCards errorId="e" currency="SAR" prices={SAVED} />);
    expect(card("monthly")).toHaveTextContent("MonthlySAR 95 / monthFlexible, cancel anytime");
    expect(card("lifetime")).toHaveTextContent(
      "LifetimePrice agreed with you before you payOne payment, no monthly fees",
    );
    expect(document.body.textContent).not.toContain("£");
  });
});
