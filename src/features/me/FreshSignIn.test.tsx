// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_QUEUE_KEY } from "@/features/reviews/feedback-queue";
import { REVIEW_DRAFT_KEY } from "@/features/reviews/review-draft";
import { QUEUE_KEY } from "@/features/shop/request-queue";
import { pendingKey } from "@/lib/game/pending";
import { FreshSignIn } from "./FreshSignIn";

const endSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-sign-out", () => ({ endSession }));
vi.mock("@/features/member-card/card-cache", () => ({ clearCardCache: () => Promise.resolve() }));
vi.mock("@/features/auth/CustomerSignInForm", () => ({
  CustomerSignInForm: ({ lockedEmail }: { lockedEmail: string }) => (
    <p>email link: {lockedEmail}</p>
  ),
}));

const assign = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: { assign } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  window.localStorage.clear();
  vi.clearAllMocks();
});

const panel = (team?: boolean) => (
  <FreshSignIn
    email="a@example.com"
    returnTo="/me/profile"
    reason="Please sign in again."
    {...(team === undefined ? {} : { team })}
  />
);

describe("[P5-14] FreshSignIn: the sign-in the account can use", () => {
  it("a customer gets the email link", () => {
    render(panel());
    expect(screen.getByText("email link: a@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Go to staff sign-in" })).toBeNull();
  });

  it("a team account goes to the staff sign-in, signed out first, and comes back", async () => {
    endSession.mockResolvedValue("ended");
    render(panel(true));
    expect(screen.queryByText(/email link/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go to staff sign-in" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/staff/sign-in?returnTo=%2Fme%2Fprofile");
    });
    expect(endSession).toHaveBeenCalledOnce();
  });

  it.each([QUEUE_KEY, FEEDBACK_QUEUE_KEY, REVIEW_DRAFT_KEY, pendingKey("user-1")])(
    "with %s waiting on this device, it says the sign-out deletes it",
    (key) => {
      window.localStorage.setItem(key, "[1]");
      render(panel(true));
      expect(screen.getByText(/hasn't been sent yet.*will be deleted/)).toBeInTheDocument();
    },
  );

  it("with nothing waiting it says nothing about it, nor to a customer, who isn't signed out", () => {
    const { unmount } = render(panel(true));
    expect(screen.queryByText(/will be deleted/)).toBeNull();
    unmount();
    window.localStorage.setItem(QUEUE_KEY, "[1]");
    render(panel());
    expect(screen.queryByText(/will be deleted/)).toBeNull();
  });

  it("a sign-out that failed stays on the page", async () => {
    endSession.mockResolvedValue("unreachable");
    render(panel(true));
    fireEvent.click(screen.getByRole("button", { name: "Go to staff sign-in" }));
    expect(await screen.findByTestId("sign-out-failed")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });
});
