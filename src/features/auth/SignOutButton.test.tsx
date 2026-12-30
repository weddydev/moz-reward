// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_QUEUE_KEY } from "@/features/reviews/feedback-queue";
import { QUEUE_KEY } from "@/features/shop/request-queue";
import { bestKey } from "@/lib/game/best";
import { SignOutButton } from "./SignOutButton";

const endSession = vi.hoisted(() => vi.fn());
const leaveSheets = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/components/ui/sheet-history", () => ({ leaveSheets }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast }));
vi.mock("@/lib/auth-sign-out", () => ({ endSession }));
vi.mock("@/features/member-card/card-cache", () => ({ clearCardCache: () => Promise.resolve() }));

const assign = vi.fn();
const replace = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { assign, replace, href: realLocation.href, origin: realLocation.origin },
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/**
 * Security review M1 (P1-C close) and the P3-A close: what this phone queued offline (point requests, private
 * feedback) goes with the session, once the sign-out has really ended it.
 */
describe("[P3-03] sign-out and this phone's offline queues", () => {
  it("[P3-03] a sign-out that worked clears the queued requests and the queued feedback", async () => {
    endSession.mockResolvedValue("ended");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/sign-in");
    });
    expect(window.localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(window.localStorage.getItem(FEEDBACK_QUEUE_KEY)).toBeNull();
  });

  it("[P5-01] a sign-out that worked also forgets this phone's Stack the Gold best scores (FOLLOWUPS L303)", async () => {
    window.localStorage.setItem(bestKey("user-a"), "42");
    window.localStorage.setItem(bestKey("user-b"), "7");
    window.localStorage.setItem("moz.prefs.sound", "on");
    endSession.mockResolvedValue("ended");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/sign-in");
    });
    expect(window.localStorage.getItem(bestKey("user-a"))).toBeNull();
    expect(window.localStorage.getItem(bestKey("user-b"))).toBeNull();
    // Device preferences are not account data: they stay.
    expect(window.localStorage.getItem("moz.prefs.sound")).toBe("on");
  });

  it("[P3-03] a sign-out that failed (offline) keeps both", async () => {
    endSession.mockResolvedValue("unreachable");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("alert");
    expect(window.localStorage.getItem(QUEUE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(FEEDBACK_QUEUE_KEY)).not.toBeNull();
  });

  // P5-C close MEDIUM: going on to the sign-in page still signed in looked like a sign-out that worked (a shared
  // phone keeps the session). The page stays, says so, and the button can be pressed again.
  it("[P5-08] a sign-out that failed stays on the page and says so; a second press can still sign out", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    endSession.mockResolvedValueOnce("unreachable").mockResolvedValueOnce("ended");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You're offline. Check your connection and try again. You may still be signed in.",
    );
    expect(assign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/sign-in");
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("[P5-14] a refused sign-out (429, 5xx) has its own words, not the connection's, and keeps the queues", async () => {
    endSession.mockResolvedValue("refused");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We couldn't sign you out, so you may still be signed in. Please wait a moment and try again.",
    );
    expect(assign).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(QUEUE_KEY)).not.toBeNull();
  });

  it("[P5-14] while a sign-out is under way the button is disabled and a second press does nothing", async () => {
    let answer: (result: string) => void = () => undefined;
    endSession.mockReturnValue(
      new Promise<string>((resolve) => {
        answer = resolve;
      }),
    );
    render(<SignOutButton to="/sign-in" />);
    const button = screen.getByRole("button", { name: "Sign out" });
    expect(button).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(endSession).toHaveBeenCalledOnce();
    answer("refused");
    await screen.findByRole("alert");
    expect(button).not.toHaveAttribute("aria-disabled", "true");
  });

  it("[P5-14] back from the browser's page cache after a sign-out, the signed-in page is left at once", async () => {
    endSession.mockResolvedValue("ended");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledOnce();
    });
    // The page's own first load is a pageshow too, not a return.
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: false }));
    expect(replace).not.toHaveBeenCalled();
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
  });

  it("[P5-14] back from the page cache without a finished sign-out, the page stays", async () => {
    endSession.mockResolvedValue("refused");
    render(<SignOutButton to="/sign-in" />);
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("alert");
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    expect(replace).not.toHaveBeenCalled();
  });

  // Security review of H-142's menus (MEDIUM): the phone's More sheet unmounts the button when it closes, and the
  // failure went with it. A shared shop phone would stay signed in without a word.
  it("[P5-14] a sign-out that fails after its button left the screen says so in a toast that stays, with Try again", async () => {
    let answer: (r: string) => void = () => undefined;
    endSession
      .mockReturnValueOnce(new Promise<string>((resolve) => (answer = resolve)))
      .mockResolvedValueOnce("ended");
    const { unmount } = render(<SignOutButton to="/staff/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    unmount();
    answer("refused");
    await waitFor(() => {
      expect(toast).toHaveBeenCalledOnce();
    });
    const [message, tone, action] = toast.mock.calls[0] as [
      string,
      string,
      { label: string; onPress: () => void },
    ];
    expect(message).toContain("you may still be signed in");
    expect(tone).toBe("error");
    expect(action.label).toBe("Try again");
    expect(assign).not.toHaveBeenCalled();
    action.onPress();
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/staff/sign-in");
    });
  });

  it("[P5-14] a failure with the button still on screen is said beside it, not in a toast", async () => {
    endSession.mockResolvedValue("refused");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("alert");
    expect(toast).not.toHaveBeenCalled();
  });

  it("[P5-14] an open sheet's history entry is taken off before the page is left", async () => {
    endSession.mockResolvedValue("ended");
    render(<SignOutButton to="/sign-in" />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledOnce();
    });
    expect(leaveSheets).toHaveBeenCalledOnce();
    expect(leaveSheets.mock.invocationCallOrder[0]).toBeLessThan(
      assign.mock.invocationCallOrder[0] ?? 0,
    );
  });
});
