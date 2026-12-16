// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chip, ChipGroup } from "./Chip";

const LONG = "The Very Long Named Coffee Roasters and Bakery of Upper Little Wallop";
const rect = (left: number, width: number): DOMRect => new DOMRect(left, 0, width, 40);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A 300 px row whose second chip starts at 500 px. */
function row(selected: number): React.JSX.Element {
  return (
    <ChipGroup label="Shop" wrap={false}>
      {["Practice", LONG].map((name, i) => (
        <Chip key={name} selected={i === selected} onToggle={() => undefined}>
          {name}
        </Chip>
      ))}
    </ChipGroup>
  );
}

describe("[P5-09] chips with long names", () => {
  it("cuts the name with an ellipsis and keeps the whole name as the button's", () => {
    render(row(1));
    const chip = screen.getByRole("button", { name: LONG });
    expect(chip.querySelector(".truncate")?.textContent).toBe(LONG);
  });

  it("a scrolling row opens on its selected chip and follows the selection; a seen one doesn't move it", () => {
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.getAttribute("role") === "group") return rect(0, 300);
      return this.textContent === LONG ? rect(500, 200) : rect(0, 100);
    });
    const { rerender } = render(row(0));
    expect(scrollTo).not.toHaveBeenCalled();
    rerender(row(1));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 450, behavior: "smooth" });
    cleanup();
    render(row(1));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 450, behavior: "instant" });
  });
});
