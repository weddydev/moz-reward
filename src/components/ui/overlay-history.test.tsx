// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { BottomSheet } from "./BottomSheet";
import { SHEET_STATE_KEY } from "./sheet-history";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

const sheetToken = (): unknown =>
  (window.history.state as Record<string, unknown> | null)?.[SHEET_STATE_KEY];

/**
 * KI-243 (CI 48848097138, WebKit): a lazy sheet (the shop page's receipt) committed outside a click, so its passive
 * effects ran a frame after the layout effect had already shown the dialog. A Back in that frame found no entry of
 * the sheet's own and left the page. The entry is pushed before the dialog is shown, in the same commit.
 */
describe("[P4-04] Overlay historyBack: the sheet's entry exists once the sheet is shown", () => {
  it("[P4-04] the history entry is pushed before the dialog opens (no Back window that leaves the page)", () => {
    const seen: unknown[] = [];
    render(
      <BottomSheet
        open
        onClose={() => undefined}
        title="Receipt 1"
        historyBack
        onOpened={() => {
          seen.push(sheetToken());
        }}
      >
        <p>body</p>
      </BottomSheet>,
    );
    expect(seen).toHaveLength(1);
    expect(typeof seen[0]).toBe("string");
  });
});
