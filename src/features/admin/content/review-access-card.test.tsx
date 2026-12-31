// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFeatureFlag } from "@/features/flags/actions";
import { FLAG_STALE_MESSAGE } from "@/lib/flag-switches";
import type { ReviewAccessCardData } from "@/lib/review-access";
import { ReviewAccessCard } from "./ReviewAccessCard";

const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/features/flags/actions", () => ({ setFeatureFlag: vi.fn() }));

/** W7 (C-327) part 3c: the card's own behaviour; the server's: tests/integration/review-access-card.test.ts. */
const OPEN: ReviewAccessCardData = {
  state: "open",
  until: "2027-01-15T14:05:00.000Z",
  reason: null,
  version: "v1",
  editable: true,
};
const OFF: ReviewAccessCardData = { ...OPEN, state: "off", until: null };
const EXPIRED: ReviewAccessCardData = { ...OPEN, state: "closed", until: null, reason: "expired" };

const toggle = (): HTMLElement => screen.getByRole("switch", { name: "Reviewers can sign in" });
const renew = (): HTMLElement => screen.getByRole("button", { name: "Renew for 14 days" });
const state = (): HTMLElement => screen.getByTestId("review-access-state");
const answer = (enabled: boolean, version: string) => ({
  ok: true as const,
  data: { key: "review_access" as const, enabled, from: !enabled, version },
});
/** Presses it once hydrated, then the dialog's yes; the dialog is found by its name. */
async function press(control: () => HTMLElement, title: string, yes: string): Promise<void> {
  await waitFor(() => {
    expect(control()).toBeEnabled();
  });
  fireEvent.click(control());
  expect(await screen.findByRole("dialog", { name: title })).toBeInTheDocument();
  expect(setFeatureFlag).not.toHaveBeenCalled(); // nothing is sent before the yes
  fireEvent.click(screen.getByRole("button", { name: yes }));
}

beforeEach(() => {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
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
  vi.clearAllMocks();
});

describe("[P5-13] Google Play reviewers card", () => {
  it.each([
    [OPEN, "Open until 15 Jan 2027, 14:05", "true", null],
    [OFF, "Off", "false", null],
    [EXPIRED, "On, but closed", "true", "The 14 days are over."],
    [
      { ...EXPIRED, reason: "no_code" },
      "On, but closed",
      "true",
      "This server has no valid review code yet.",
    ],
    [
      { ...EXPIRED, reason: "forced_off" },
      "On, but closed",
      "true",
      "This server's settings force it off.",
    ],
    [
      { ...EXPIRED, reason: "no_admin" },
      "On, but closed",
      "true",
      "The admin who turned it on no longer has an account.",
    ],
    [{ ...OFF, reason: "no_code" }, "Off", "false", "This server has no valid review code yet."],
  ] as const)("[P5-13] says the state and why: %#", (card, words, checked, why) => {
    render(<ReviewAccessCard card={card} />);
    expect(screen.getByRole("region", { name: "Google Play reviewers" })).toBeInTheDocument();
    expect(state()).toHaveTextContent(new RegExp(`^${words}$`));
    expect(toggle()).toHaveAttribute("aria-checked", checked);
    expect(toggle()).toHaveAccessibleDescription(`Now: ${words}${why === null ? "" : `. ${why}`}`);
  });

  it("[P5-13] turns on after a yes, and shows the server's own date once the page has it", async () => {
    vi.mocked(setFeatureFlag).mockResolvedValue(answer(true, "v2"));
    const { rerender } = render(<ReviewAccessCard card={OFF} />);
    expect(screen.queryByTestId("review-access-renew")).toBeNull();
    await press(toggle, "Let Google's reviewers in?", "Turn on");
    await waitFor(() => {
      expect(state()).toHaveTextContent("On. Checking until when…");
    });
    expect(setFeatureFlag).toHaveBeenCalledExactlyOnceWith({
      key: "review_access",
      enabled: true,
      base: "v1",
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(toastMock).toHaveBeenCalledWith(
      "Google's reviewers can sign in for 14 days.",
      "success",
    );
    rerender(<ReviewAccessCard card={{ ...OPEN, version: "v2" }} />);
    expect(state()).toHaveTextContent("Open until 15 Jan 2027, 14:05");
  });

  it("[P5-13] turns off after a yes that says reviewers are signed out", async () => {
    vi.mocked(setFeatureFlag).mockResolvedValue(answer(false, "v2"));
    render(<ReviewAccessCard card={OPEN} />);
    await press(toggle, "Turn the reviewers' sign-in off?", "Turn off");
    await waitFor(() => {
      expect(state()).toHaveTextContent(/^Off$/);
    });
    expect(setFeatureFlag).toHaveBeenCalledExactlyOnceWith({
      key: "review_access",
      enabled: false,
      base: "v1",
    });
    expect(screen.queryByTestId("review-access-renew")).toBeNull();
  });

  it.each([
    ["open", OPEN],
    ["expired", EXPIRED],
  ])("[P5-13] renews while %s: the same change as turning it on", async (_, card) => {
    vi.mocked(setFeatureFlag).mockResolvedValue(answer(true, "v2"));
    render(<ReviewAccessCard card={card} />);
    await press(renew, "Renew for 14 days?", "Renew");
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Renewed for 14 days from now.", "success");
    });
    expect(setFeatureFlag).toHaveBeenCalledExactlyOnceWith({
      key: "review_access",
      enabled: true,
      base: "v1",
    });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("[P5-13] a refusal stays in the dialog; a switch someone else changed is said and the page read again", async () => {
    vi.mocked(setFeatureFlag)
      .mockResolvedValueOnce({ ok: false, error: { code: "FORBIDDEN", message: "Not allowed." } })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "CONFLICT", message: FLAG_STALE_MESSAGE },
      });
    render(<ReviewAccessCard card={OFF} />);
    await press(toggle, "Let Google's reviewers in?", "Turn on");
    expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed.");
    expect(state()).toHaveTextContent(/^Off$/);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(FLAG_STALE_MESSAGE, "error");
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(["no_code", "forced_off"] as const)(
    "[P5-13] %s: it can't be turned on or renewed here, and can always be turned off",
    async (reason) => {
      const { rerender } = render(<ReviewAccessCard card={{ ...EXPIRED, reason }} />);
      await waitFor(() => {
        expect(toggle()).toBeEnabled();
      });
      expect(renew()).toBeDisabled();
      rerender(<ReviewAccessCard card={{ ...OFF, reason }} />);
      expect(toggle()).toBeDisabled();
    },
  );

  it("[P5-13] a moderator reads the state and has nothing to press", () => {
    render(<ReviewAccessCard card={{ ...EXPIRED, editable: false }} />);
    expect(state()).toHaveTextContent("On, but closed");
    expect(screen.getByTestId("review-access-why")).toHaveTextContent("The 14 days are over.");
    expect(screen.getByTestId("review-access-read-only")).toBeVisible();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
