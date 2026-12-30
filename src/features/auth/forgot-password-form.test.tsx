// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as TurnstileModule from "@/components/security/Turnstile";

const mocks = vi.hoisted(() => ({ request: vi.fn(), token: "tok", mounts: 0, action: "" }));
vi.mock("./password-reset-actions", () => ({ requestPasswordResetAction: mocks.request }));
vi.mock("@/components/security/Turnstile", () => ({
  Turnstile: ({ onToken, action }: Parameters<typeof TurnstileModule.Turnstile>[0]) => {
    useEffect(() => {
      mocks.mounts += 1;
      mocks.action = action ?? "";
      onToken?.(mocks.token);
      // Once per mount, as the widget: a new challenge is a new mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  },
}));

const { ForgotPasswordForm } = await import("./ForgotPasswordForm");

const SEND = "Email me a link";
const emailField = (): HTMLElement => screen.getByLabelText("Email");
function ask(email: string): void {
  fireEvent.change(emailField(), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: SEND }));
}

beforeEach(() => {
  mocks.token = "tok";
  mocks.mounts = 0;
  mocks.request.mockResolvedValue({ ok: true, data: { requested: true } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("[P5-14] the forgotten password form", () => {
  it("asks once with the typed address and the check's token, then says the same for every address", async () => {
    render(<ForgotPasswordForm />);
    expect(emailField()).toHaveAttribute("autocomplete", "username");
    ask("  Sam@Shop.test ");
    const sent = await screen.findByTestId("password-link-sent");
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith({
      email: "Sam@Shop.test",
      turnstileToken: "tok",
    });
    expect(mocks.action).toBe("password-reset");
    expect(sent).toHaveTextContent("If that address belongs to a shop team account");
    expect(sent).toHaveTextContent("The link works once, for 30 minutes.");
    // Never the address, nor whether it is known.
    expect(document.body).not.toHaveTextContent("Sam@Shop.test");
    expect(sent).toHaveFocus();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("'Ask again' brings the form back, with the address kept and a fresh security check", async () => {
    render(<ForgotPasswordForm />);
    ask("sam@shop.test");
    fireEvent.click(await screen.findByRole("button", { name: "Ask again" }));
    expect(emailField()).toHaveValue("sam@shop.test");
    expect(emailField()).toHaveFocus();
    expect(mocks.mounts).toBe(2);
  });

  it.each([
    ["", "Please enter your email address."],
    ["not-an-email", "Enter a valid email address, like name@example.com."],
  ])("'%s' is refused on the field, which takes the focus; nothing is sent", (value, message) => {
    render(<ForgotPasswordForm />);
    ask(value);
    expect(emailField()).toHaveAccessibleDescription(message);
    expect(emailField()).toHaveAttribute("aria-invalid", "true");
    expect(emailField()).toHaveFocus();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("no answer from the security check yet: says so, sends nothing", () => {
    mocks.token = "";
    render(<ForgotPasswordForm />);
    ask("sam@shop.test");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Please complete the security check and try again.",
    );
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("too many tries: the server's words, the address kept, a fresh check for the next try", async () => {
    mocks.request.mockResolvedValue({
      ok: false,
      error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again in 2 hours." },
    });
    render(<ForgotPasswordForm />);
    ask("sam@shop.test");
    expect(await screen.findByRole("alert")).toHaveTextContent("try again in 2 hours");
    expect(emailField()).toHaveValue("sam@shop.test");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: SEND })).toBeEnabled();
    });
    expect(mocks.mounts).toBe(2);
  });

  it("the server can't be reached: says so, and the form can be sent again", async () => {
    mocks.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<ForgotPasswordForm />);
    ask("sam@shop.test");
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach Moz Rewards.");
    // The new security check hands over its token a moment after the message shows; a click before that is refused.
    await waitFor(() => {
      expect(mocks.mounts).toBe(2);
    });
    fireEvent.click(screen.getByRole("button", { name: SEND }));
    expect(await screen.findByTestId("password-link-sent")).toBeInTheDocument();
  });

  it("two submits at once send one request", async () => {
    render(<ForgotPasswordForm />);
    fireEvent.change(emailField(), { target: { value: "sam@shop.test" } });
    const form = emailField().closest("form");
    if (!form) throw new Error("no form");
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByTestId("password-link-sent");
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("without JavaScript the button stays off and the page says why", () => {
    const html = renderToString(<ForgotPasswordForm />);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toMatch(/<noscript>.*Asking for a link needs JavaScript\..*<\/noscript>/);
  });
});
