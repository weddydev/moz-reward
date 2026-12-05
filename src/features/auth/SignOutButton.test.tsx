// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_QUEUE_KEY } from "@/features/reviews/feedback-queue";
import { QUEUE_KEY } from "@/features/shop/request-queue";
import { SignOutButton } from "./SignOutButton";

const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut } }));
vi.mock("@/features/member-card/card-cache", () => ({ clearCardCache: () => Promise.resolve() }));

const assign = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { assign, href: realLocation.href, origin: realLocation.origin },
  });
  window.localStorage.setItem(QUEUE_KEY, JSON.stringify([{ userId: "u", shopId: "s", key: "k" }]));
  window.localStorage.setItem(
    FEEDBACK_QUEUE_KEY,
    JSON.stringify([{ userId: "u", at: new Date().toISOString(), input: { idempotencyKey: "f" } }]),
  );
});

afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  window.localStorage.clear();
  vi.clearAllMocks();
});

/**
 * Security review M1 (P1-C close) and the P3-A close: what this phone queued offline (point requests, private
 * feedback) goes with the session, once the sign-out has really ended it.
 */
describe("[P3-03] sign-out and this phone's offline queues", () => {
  it("[P3-03] a sign-out that worked clears the queued requests and the queued feedback", async () => {
    signOut.mockResolvedValue({ error: null });
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/sign-in");
    });
    expect(window.localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(window.localStorage.getItem(FEEDBACK_QUEUE_KEY)).toBeNull();
  });

  it("[P3-03] a sign-out that failed (offline) keeps both", async () => {
    signOut.mockResolvedValue({ error: { message: "offline" } });
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/sign-in");
    });
    expect(window.localStorage.getItem(QUEUE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(FEEDBACK_QUEUE_KEY)).not.toBeNull();
  });
});
