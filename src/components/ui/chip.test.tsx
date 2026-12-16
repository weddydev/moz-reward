// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chip, ChipGroup } from "./Chip";

const LONG = "The Very Long Named Coffee Roasters and Bakery of Upper Little Wallop";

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

  it("a scrolling row opens on its selected chip and follows the selection, not every render", () => {
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent === LONG ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
    const { rerender } = render(row(1));
    const group = screen.getByRole("group", { name: "Shop" });
    expect(group.scrollLeft).toBe(450);
    group.scrollLeft = 20; // scrolled by hand
    rerender(row(1));
    expect(group.scrollLeft).toBe(20);
    rerender(row(0));
    rerender(row(1));
    expect(group.scrollLeft).toBe(450);
  });
});
