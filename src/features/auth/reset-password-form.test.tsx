// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ complete: vi.fn(), replace: vi.fn() }));
vi.mock("./password-reset-actions", () => ({ completePasswordResetAction: mocks.complete }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));

const { ResetPasswordForm } = await import("./ResetPasswordForm");
const { EARLY_LINK_SCRIPT } = await import("@/lib/link-fragment-prepaint");

const TOKEN = "Ab1_-".repeat(8) + "xyz";
const GOOD = "a brand new passphrase";
const field = (): HTMLElement => screen.getByLabelText("New password");
const again = (): HTMLElement => screen.getByLabelText("Type it again");

function open(hash: string): void {
  window.history.replaceState(null, "", `/staff/reset-password${hash}`);
  render(<ResetPasswordForm />);
}
function save(password: string, repeat = password): void {
  fireEvent.change(field(), { target: { value: password } });
  fireEvent.change(again(), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
}

beforeEach(() => {
  mocks.complete.mockResolvedValue({ ok: true, data: { changed: true } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("[P5-14] choosing a new password from the emailed link", () => {
  it("reads the token once, takes it out of the address bar at once and shows it nowhere", async () => {
    open(`#${TOKEN}`);
    expect(window.location.hash).toBe("");
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(mocks.complete).not.toHaveBeenCalled(); // opening changes nothing (mail scanners)
    // The router's own copy of the address is told as well, a moment later (it would write the token back).
    await act(() => Promise.resolve());
    expect(window.location.href).not.toContain(TOKEN);
  });

  it("sends the token in the action only, then goes to the sign-in page, which says what happened", async () => {
    open(`#${TOKEN}`);
    for (const f of [field(), again()]) {
      expect(f).toHaveAttribute("autocomplete", "new-password");
      expect(f).toHaveAttribute("type", "password");
      // A pasted long password must be refused, never cut short without a word.
      expect(f).not.toHaveAttribute("maxlength");
    }
    save(GOOD);
    await vi.waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith("/staff/sign-in?changed=1");
    });
    expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({ token: TOKEN, password: GOOD });
  });

  it.each([
    ["eleven char", "eleven char", "New password", "Use between 12 and 128 characters."],
    ["x".repeat(129), "x".repeat(129), "New password", "Use between 12 and 128 characters."],
    [GOOD, `${GOOD}!`, "Type it again", "The passwords don't match."],
  ])(
    "refused before sending, on the field, which takes the focus (%#)",
    (pw, rep, label, message) => {
      open(`#${TOKEN}`);
      save(pw, rep);
      const wrong = screen.getByLabelText(label);
      expect(wrong).toHaveAccessibleDescription(message);
      expect(wrong).toHaveAttribute("aria-invalid", "true");
      expect(wrong).toHaveFocus();
      expect(mocks.complete).not.toHaveBeenCalled();
    },
  );

  it("a password from a data breach: said on the field, and the link still works", async () => {
    const breached = "This password has appeared in a data breach. Please choose a different one.";
    mocks.complete.mockResolvedValueOnce({
      ok: false,
      error: { code: "VALIDATION", message: breached, fieldErrors: { password: [breached] } },
    });
    open(`#${TOKEN}`);
    save("password123456");
    await vi.waitFor(() => {
      expect(field()).toHaveAccessibleDescription(breached);
    });
    expect(field()).toHaveFocus();
    save(GOOD);
    await vi.waitFor(() => {
      expect(mocks.replace).toHaveBeenCalled();
    });
  });

  it("a dead link: the form goes, one answer, and the way to a new one", async () => {
    mocks.complete.mockResolvedValue({
      ok: false,
      error: { code: "NOT_FOUND", message: "This link no longer works. Ask for a new one." },
    });
    open(`#${TOKEN}`);
    save(GOOD);
    const dead = await screen.findByTestId("password-link-dead");
    expect(dead).toHaveTextContent("This link no longer works. Ask for a new one.");
    expect(dead).toHaveFocus();
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByRole("link", { name: "Ask for a new link" })).toHaveAttribute(
      "href",
      "/staff/forgot-password",
    );
  });

  it("no token (a reload after it was read): open the link again; a broken one is dead", () => {
    open("");
    expect(screen.getByTestId("password-link-missing")).toHaveTextContent(
      "Open the link from your email again.",
    );
    cleanup();
    open("#nonsense");
    expect(window.location.hash).toBe("");
    expect(screen.getByTestId("password-link-dead")).toBeInTheDocument();
  });

  /** The browser's own steps for a fragment opened on the page; `now`: the address by the time the event arrives. */
  function follow(hash: string, now = hash): void {
    const page = "/staff/reset-password";
    act(() => {
      window.history.replaceState(null, "", `${page}${now}`);
      window.dispatchEvent(
        new HashChangeEvent("hashchange", { newURL: `${window.location.origin}${page}${hash}` }),
      );
    });
  }

  it("another link opened on the same page takes over", () => {
    open("#nonsense");
    follow(`#${TOKEN}`);
    expect(window.location.hash).toBe("");
    expect(field()).toBeInTheDocument();
  });

  it("the other link is the one the event names, even when the address has moved on", () => {
    open("#nonsense");
    follow(`#${TOKEN}`, "");
    expect(field()).toBeInTheDocument();
  });

  it("a link to a part of the page (the skip link) is no other link: the form and what was typed stay", () => {
    const main = Object.assign(document.createElement("main"), { id: "main" });
    document.body.append(main);
    try {
      open(`#${TOKEN}`);
      fireEvent.change(field(), { target: { value: GOOD } });
      follow("#main");
      expect(field()).toHaveValue(GOOD);
      expect(window.location.hash).toBe("#main");
    } finally {
      main.remove();
    }
  });

  it("the skip link used before the page is ready: the token is out of the address, and the form sends it", async () => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- our own constant, as the browser runs it
    (new Function(EARLY_LINK_SCRIPT) as () => void)();
    window.history.replaceState(null, "", `/staff/reset-password#${TOKEN}`);
    document.body.innerHTML = '<a href="#main">Skip to content</a><main id="main"></main>';
    const skip = screen.getByText("Skip to content");
    // jsdom follows the link a moment later, in another test: `open` puts `#main` there instead.
    skip.addEventListener("click", (e) => {
      e.preventDefault();
    });
    try {
      fireEvent.click(skip);
      open("#main");
      expect(document.body.innerHTML).not.toContain(TOKEN);
      save(GOOD);
      await vi.waitFor(() => {
        expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({ token: TOKEN, password: GOOD });
      });
      // Read once: nothing holds it any more.
      cleanup();
      open("#main");
      expect(screen.getByTestId("password-link-missing")).toBeInTheDocument();
    } finally {
      document.body.innerHTML = "";
    }
  });

  it("a broken link opened over a good one: the message has the focus; one the page came with leaves it alone", () => {
    open("#nonsense");
    expect(screen.getByTestId("password-link-dead")).not.toHaveFocus();
    cleanup();
    open(`#${TOKEN}`);
    field().focus();
    follow("#nonsense");
    expect(screen.getByTestId("password-link-dead")).toHaveFocus();
  });

  it.each([
    ["RATE_LIMITED", "Too many attempts. Please try again in 10 minutes."],
    ["UNAVAILABLE", "This is briefly unavailable. Please try again in a minute."],
  ])("%s: the server's words, and the form stays", async (code, message) => {
    mocks.complete.mockResolvedValue({ ok: false, error: { code, message } });
    open(`#${TOKEN}`);
    save(GOOD);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(field()).toHaveValue(GOOD);
  });

  it("the server can't be reached: says so, and the same press works again", async () => {
    mocks.complete.mockRejectedValueOnce(new TypeError("Load failed"));
    open(`#${TOKEN}`);
    save(GOOD);
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach Moz Rewards.");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    await vi.waitFor(() => {
      expect(mocks.replace).toHaveBeenCalled();
    });
  });

  it("without JavaScript the button stays off and the page says why", () => {
    const html = renderToString(<ResetPasswordForm />);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toMatch(/<noscript>.*Choosing a new password needs JavaScript\..*<\/noscript>/);
  });
});
