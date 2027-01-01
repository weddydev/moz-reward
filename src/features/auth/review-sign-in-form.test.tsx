// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewSignInForm } from "./ReviewSignInForm";

const post = vi.hoisted(() => vi.fn());
const assign = vi.fn();
vi.mock("@/lib/auth-client", () => ({ authClient: { $fetch: post } }));

const EMAIL = "someone@example.test";
const CODE = "Ab1".repeat(10) + "Zz";

beforeEach(() => {
  vi.stubGlobal("location", { assign });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function submit(email = EMAIL, code = CODE): void {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Review code"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

/** W7 part 5 (C-327, docs/plans/review-account.md W1): the two fields and what each answer says. */
describe("[P5-13] the reviewers' sign-in form", () => {
  it("[P5-13] sends the email and the code, without pasted spaces, and opens the wallet", async () => {
    post.mockResolvedValue({ data: { ok: true }, error: null });
    render(<ReviewSignInForm />);
    submit(` ${EMAIL} `, ` ${CODE} `);
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/wallet");
    });
    expect(post).toHaveBeenCalledWith("/sign-in/review", {
      method: "POST",
      body: { email: EMAIL, code: CODE },
    });
  });

  it.each([
    ["", CODE],
    [EMAIL, "  "],
  ])("[P5-13] asks for what is missing and sends nothing", async (email, code) => {
    render(<ReviewSignInForm />);
    submit(email, code);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please enter the email and the review code.",
    );
    expect(post).not.toHaveBeenCalled();
  });

  const REFUSED =
    "That didn't work. Check the email and the code, or wait 15 minutes and try again.";
  it.each([
    [401, REFUSED, REFUSED],
    [404, undefined, "This sign-in is closed at the moment."],
    [429, undefined, "Too many attempts. Please wait and try again."],
    [500, "a detail nobody should read", "Something went wrong. Please try again."],
  ])(
    "[P5-13] a %i answer is said in plain words and can be tried again",
    async (status, message, shown) => {
      post.mockResolvedValue({ data: null, error: { status, message } });
      render(<ReviewSignInForm />);
      submit();
      expect(await screen.findByRole("alert")).toHaveTextContent(shown);
      expect(assign).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    },
  );

  it("[P5-13] says so when the server can't be reached", async () => {
    post.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ReviewSignInForm />);
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach Moz Rewards.");
  });
});
