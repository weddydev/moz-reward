// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FiltersDisclosure } from "./FiltersDisclosure";

describe("[P2-16] FiltersDisclosure: long filter forms on phones", () => {
  it("[P2-16] names how many filters are set, and opens and closes the extra fields", () => {
    render(
      <FiltersDisclosure active={2}>
        <label>
          Status <input />
        </label>
      </FiltersDisclosure>,
    );
    const toggle = screen.getByRole("button", { name: "Filters (2)" });
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Hidden below md only: from md the fields sit in the form's grid as before.
    expect(panel).toHaveClass("max-md:hidden", "md:contents");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveClass("max-md:hidden");
    expect(panel).toHaveClass("contents");
  });

  it("[P2-16] says plain 'Filters' with none set", () => {
    render(
      <FiltersDisclosure active={0}>
        <span>x</span>
      </FiltersDisclosure>,
    );
    expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument();
  });
  it("[P4-08] a submit that only applies the folded fields folds with them below md, and keeps its grid cell from md", () => {
    render(
      <FiltersDisclosure active={0} submit={<button type="submit">Show flags</button>}>
        <label>
          Severity <input />
        </label>
      </FiltersDisclosure>,
    );
    const toggle = screen.getByRole("button", { name: "Filters" });
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    const submit = screen.getByRole("button", { name: "Show flags" });
    // Inside the folded panel: hidden with the fields below md, in the form's grid (contents) from md.
    expect(panel).toContainElement(submit);
    expect(panel?.lastElementChild).toBe(submit);
    expect(panel).toHaveClass("max-md:hidden", "md:contents");
    fireEvent.click(toggle);
    expect(panel).toHaveClass("contents");
    expect(panel).toContainElement(submit);
  });
});
