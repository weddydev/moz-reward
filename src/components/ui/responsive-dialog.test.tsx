// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ResponsiveDialog } from "./ResponsiveDialog";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A jsdom matchMedia where only the desktop (lg) query answers `desktop`. */
function viewport(desktop: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("1024px") ? desktop : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe("[P2-15] ResponsiveDialog: admin dialogs on phones (P2-C close D3)", () => {
  it("is a bottom sheet on a phone (below the lg breakpoint)", () => {
    viewport(false);
    render(
      <ResponsiveDialog open onClose={() => undefined} title="Reset 2FA?">
        body
      </ResponsiveDialog>,
    );
    expect(screen.getByRole("dialog", { name: "Reset 2FA?" }).getAttribute("data-kind")).toBe(
      "sheet",
    );
  });

  it("is a centred modal from the lg breakpoint up", () => {
    viewport(true);
    render(
      <ResponsiveDialog open onClose={() => undefined} title="Reset 2FA?">
        body
      </ResponsiveDialog>,
    );
    expect(screen.getByRole("dialog", { name: "Reset 2FA?" }).getAttribute("data-kind")).toBe(
      "modal",
    );
  });
});
