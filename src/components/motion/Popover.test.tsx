// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Popover } from "./Popover";

/** Presses Tab where focus is; true when the popover moved focus itself instead of leaving it to the browser. */
function tab(shiftKey = false): boolean {
  const from = document.activeElement;
  if (!(from instanceof HTMLElement)) throw new Error("nothing has focus");
  let moved = false;
  act(() => {
    moved = !fireEvent.keyDown(from, { key: "Tab", shiftKey });
  });
  return moved;
}

const button = (name: string): HTMLElement => screen.getByRole("button", { name });

describe("[P5-14] Tab in and out of a popover follows its trigger, not the end of <body>", () => {
  afterEach(cleanup);

  const open = (after: React.ReactNode, body?: React.ReactNode): void => {
    render(
      <>
        <button type="button">Before</button>
        <Popover label="Open" title="Demo">
          {body ?? (
            <>
              <button type="button">First</button>
              <button type="button">Last</button>
            </>
          )}
        </Popover>
        {after}
      </>,
    );
    fireEvent.click(button("Open"));
  };

  it("[P5-14] Tab past the last control goes to what follows the trigger, and the popover closes", () => {
    open(<button type="button">After</button>);
    button("Last").focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(button("After"));
    expect(button("Open").getAttribute("aria-expanded")).toBe("false");
  });

  it("[P5-14] with nothing after the trigger, Tab past the last control goes to the trigger and closes it", () => {
    open(<button disabled>Off</button>);
    button("Last").focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(button("Open"));
    // Left open, the next Tab would go back into it: last control, trigger, first control, for ever.
    expect(button("Open").getAttribute("aria-expanded")).toBe("false");
    expect(tab()).toBe(false);
  });

  it("[P5-14] a control hidden with visibility is never the next one", () => {
    // jsdom has no checkVisibility: the browser's, for `visibility` alone (looked at only when asked for).
    HTMLElement.prototype.checkVisibility = function (options?: CheckVisibilityOptions) {
      return !options?.visibilityProperty || getComputedStyle(this).visibility !== "hidden";
    };
    try {
      open(
        <>
          <button type="button" style={{ visibility: "hidden" }} data-testid="unseen" />
          <button type="button">After</button>
        </>,
      );
      button("Last").focus();
      expect(tab()).toBe(true);
      expect(document.activeElement).toBe(button("After"));
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "checkVisibility");
    }
  });

  it("[P5-14] Shift+Tab from the first control, or from the panel itself, goes to the trigger", () => {
    open(<button type="button">After</button>);
    button("First").focus();
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(button("Open"));
    screen.getByRole("dialog").focus();
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(button("Open"));
  });

  it("[P5-14] Tab from the trigger of an open popover goes into it", () => {
    open(<button type="button">After</button>);
    button("Open").focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(button("First"));
  });

  it("[P5-14] a popover with nothing to tab to: Tab goes on after the trigger", () => {
    open(<button type="button">After</button>, <p>Only words</p>);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(button("After"));
  });

  it("[P5-14] Tab between its controls, and on a closed popover's trigger, stays the browser's", () => {
    open(<button type="button">After</button>);
    button("First").focus();
    expect(tab()).toBe(false);
    button("Last").focus();
    expect(tab(true)).toBe(false);
    fireEvent.keyDown(button("Last"), { key: "Escape" });
    expect(document.activeElement).toBe(button("Open"));
    expect(tab()).toBe(false);
  });

  it("[P5-14] focus leaving the trigger for the page closes it too", () => {
    open(<button type="button">After</button>);
    button("Open").focus();
    act(() => {
      button("Before").focus();
    });
    expect(button("Open").getAttribute("aria-expanded")).toBe("false");
  });
});
