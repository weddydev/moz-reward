// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffSignInForm } from "./StaffSignInForm";

const signInEmail = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(query.value),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: { signIn: { email: signInEmail }, twoFactor: {} },
}));

beforeEach(() => {
  query.value = "";
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function submit(): void {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@x.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a-long-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

/** P5-14 (fu-A-mfareset step E): what the staff sign-in says when the password alone opens nothing. */
describe("[P5-14] staff sign-in after a two-step reset", () => {
  const LINK = "Open the link in your two-step verification email on this device, then sign in.";

  it("[P5-14] says what to do next, not that the password is wrong", async () => {
    signInEmail.mockResolvedValue({
      data: null,
      error: { status: 403, code: "TWO_STEP_LINK_NEEDED", message: LINK },
    });
    render(<StaffSignInForm />);
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(LINK);
    expect(push).not.toHaveBeenCalled();
  });

  it.each([
    [401, "INVALID_EMAIL_OR_PASSWORD"],
    [403, "SOMETHING_ELSE"],
  ])("[P5-14] any other %i keeps the generic answer", async (status, code) => {
    signInEmail.mockResolvedValue({
      data: null,
      error: { status, code, message: "a detail nobody should read" },
    });
    render(<StaffSignInForm />);
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Email or password is incorrect.");
  });

  it.each([
    ["returnTo=%2Fstaff%2Finvite", "/staff/invite"],
    ["returnTo=%2Fdashboard", "/staff/security?returnTo=%2Fdashboard"],
  ])("[P5-14] signed in without a second factor yet, %s goes to %s", async (search, to) => {
    query.value = search;
    signInEmail.mockResolvedValue({ data: {}, error: null });
    render(<StaffSignInForm />);
    submit();
    await vi.waitFor(() => {
      expect(push).toHaveBeenCalledWith(to);
    });
  });
});

describe("[P5-14] a forgotten password, on the staff sign-in page", () => {
  it("offers the link; a plain sign-in has no notice", () => {
    render(<StaffSignInForm />);
    expect(screen.getByRole("link", { name: "Forgotten your password?" })).toHaveAttribute(
      "href",
      "/staff/forgot-password",
    );
    expect(screen.queryByTestId("password-changed-notice")).toBeNull();
  });

  it("after a new password: says it is changed, and that the code is still needed", () => {
    query.value = "changed=1";
    render(<StaffSignInForm />);
    expect(screen.getByTestId("password-changed-notice")).toHaveTextContent(
      "Your password is changed and you're signed out everywhere. Sign in with your new password and the code from your app.",
    );
  });
});
