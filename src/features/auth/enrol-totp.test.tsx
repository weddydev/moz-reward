// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  enable: vi.fn(),
  verifyTotp: vi.fn(),
}));
const signOut = vi.hoisted(() => vi.fn(() => Promise.resolve<{ error?: unknown }>({})));
const steps = vi.hoisted(() => [] as string[]);
vi.mock("./clear-device", () => ({
  clearAccountDataOnDevice: () => {
    steps.push("cleared");
    return Promise.resolve();
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => steps.push("next page") }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: () => Promise.resolve("data:image/png;base64,") },
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: auth, signOut },
}));

const { EnrolTotp } = await import("./EnrolTotp");

describe("[P2-16] EnrolTotp: the code field", () => {
  it("[P2-16] a wrong code marks the code field invalid (and a new code clears it)", async () => {
    auth.enable.mockResolvedValue({
      data: { totpURI: "otpauth://totp/Moz?secret=ABC", backupCodes: ["a1", "b2"] },
      error: null,
    });
    auth.verifyTotp.mockResolvedValue({ data: null, error: { message: "bad" } });
    render(<EnrolTotp />);
    fireEvent.change(screen.getByLabelText("Confirm your password"), {
      target: { value: "pw" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set up two-step verification" }));
      await Promise.resolve();
    });
    const code = await screen.findByLabelText("6-digit code");
    expect(code).not.toHaveAttribute("aria-invalid");
    fireEvent.change(code, { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Turn on two-step verification" }));
      await Promise.resolve();
    });
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code).toHaveAccessibleDescription(/That code didn't work\./);
    expect(document.activeElement).toBe(code);
    fireEvent.change(code, { target: { value: "65432" } });
    expect(code).not.toHaveAttribute("aria-invalid");
  });
});

describe("[P5-02] EnrolTotp: the sign-out that ends enrolment", () => {
  it.each([
    [
      "worked: the phone keeps nothing of the person, before the next page",
      {},
      ["cleared", "next page"],
    ],
    ["failed: the session still stands, so nothing is cleared", { error: {} }, ["next page"]],
  ])("[P5-02] %s", async (_what, answer, want) => {
    steps.length = 0;
    signOut.mockResolvedValueOnce(answer);
    auth.enable.mockResolvedValue({
      data: { totpURI: "otpauth://totp/Moz?secret=ABC", backupCodes: ["a1", "b2"] },
      error: null,
    });
    auth.verifyTotp.mockResolvedValue({ data: {}, error: null });
    const { unmount } = render(<EnrolTotp />);
    fireEvent.change(screen.getByLabelText("Confirm your password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Set up two-step verification" }));
    const code = await screen.findByLabelText("6-digit code");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-step verification" }));
    await vi.waitFor(() => {
      expect(steps).toEqual(want);
    });
    unmount();
  });
});

/** P5-14 (fu-A-mfareset step E): a set-up link closed while the person was enrolling (used, revoked or replaced). */
describe("[P5-14] EnrolTotp: a refusal that isn't about the code", () => {
  const CLOSED = "Open the link from your email again to set up two-step verification.";

  it.each([
    ["the server's words for a closed link", 403, CLOSED, CLOSED],
    ["a wrong code stays a wrong code", 401, "Invalid code", /That code didn't work\./],
  ])("[P5-14] %s", async (_what, status, message, want) => {
    auth.enable.mockResolvedValue({
      data: { totpURI: "otpauth://totp/Moz?secret=ABC", backupCodes: ["a1", "b2"] },
      error: null,
    });
    auth.verifyTotp.mockResolvedValue({ data: null, error: { status, message } });
    const { unmount } = render(<EnrolTotp />);
    fireEvent.change(screen.getByLabelText("Confirm your password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Set up two-step verification" }));
    fireEvent.change(await screen.findByLabelText("6-digit code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-step verification" }));
    expect(await screen.findByText(want)).toBeInTheDocument();
    unmount();
  });
});
