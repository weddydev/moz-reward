// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerDataActions } from "./CustomerDataActions";

vi.mock("@/components/ui/Toast", () => ({ toast: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/admin/customers",
}));
vi.mock("./actions", () => ({
  eraseCustomerAction: vi.fn(),
  openDataRequestAction: vi.fn(),
  stepUpForEraseAction: vi.fn(),
}));

beforeEach(() => {
  // jsdom has no <dialog> modal API (as in network-errors.test.tsx); matchMedia for the overlay's motion check.
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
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
  cleanup();
});

const open = (confirmWith: { kind: "member" | "email"; value: string }): HTMLInputElement => {
  render(
    <CustomerDataActions
      userId="0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11"
      name="Sam Taylor"
      confirmWith={confirmWith}
      exportOpen={false}
      deletionOpen
      canErase
    />,
  );
  fireEvent.click(screen.getByTestId("customer-erase"));
  return screen.getByTestId<HTMLInputElement>("erase-code");
};

const describedText = (input: HTMLInputElement): string =>
  (input.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .map((id) => (id ? (document.getElementById(id)?.textContent ?? "") : ""))
    .join(" ");

/**
 * Design review D6 (P2-C close): at 320 px the erase field's long label was cut off ("Type their email address to
 * confir…"). The label is short and fits; what to type goes in the help text below the field.
 */
describe("[P2-13] the erase dialog's confirm field has a short label and says what to type below it (D6)", () => {
  it("[P2-13] an account with no member ID: 'Email address to confirm', help text points at the email on the page", () => {
    const input = open({ kind: "email", value: "sam@example.com" });
    expect(screen.getByLabelText("Email address to confirm")).toBe(input);
    expect(describedText(input)).toMatch(/email address.*on this page/i);
  });

  it("[P2-13] an account with a member ID: 'Member ID to confirm', help text names the ID to type", () => {
    const input = open({ kind: "member", value: "K7M-2QX" });
    expect(screen.getByLabelText("Member ID to confirm")).toBe(input);
    expect(describedText(input)).toContain("K7M-2QX");
  });
});
