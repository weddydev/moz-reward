// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as flags from "@/features/flags/actions";
import type { FlagState } from "@/lib/flag-switches";
import * as actions from "./review-help-actions";
import { ReviewHelpCard } from "./ReviewHelpCard";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/features/flags/actions", () => ({ setFeatureFlag: vi.fn() }));
vi.mock("./review-help-actions", () => ({ setReviewHelpDailyAction: vi.fn() }));

/** P3-02b (C-205): the card's own behaviour; the E2E never switches the run's shared flag off. */
const flag = (over: Partial<FlagState> = {}): FlagState => ({
  key: "ai_review_help",
  stored: true,
  env: null,
  problem: null,
  on: true,
  version: "v1",
  ...over,
});
const CARD = { flag: flag(), perUser: 5, stored: false, editable: true };
const UNREACHABLE = "We couldn't reach Moz Rewards. Please try again.";

const toggle = (): HTMLElement => screen.getByRole("switch", { name: "Review help on" });
const field = (): HTMLInputElement => screen.getByTestId("review-help-per-user");
const save = (): void => {
  fireEvent.click(screen.getByTestId("review-help-save"));
};

beforeEach(() => {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("[P3-02b] review help card", () => {
  it("[P3-02b] the owner switches it off, then on again", async () => {
    vi.mocked(flags.setFeatureFlag)
      .mockResolvedValueOnce({
        ok: true,
        data: { key: "ai_review_help", enabled: false, from: true, version: "v2" },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { key: "ai_review_help", enabled: true, from: false, version: "v3" },
      });
    render(<ReviewHelpCard card={CARD} />);
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
    });
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Review help is off.", "success");
    });
    expect(flags.setFeatureFlag).toHaveBeenLastCalledWith({
      key: "ai_review_help",
      enabled: false,
      base: "v1",
    });
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("review-help-state")).toHaveTextContent("off");
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Review help is on.", "success");
    });
    expect(flags.setFeatureFlag).toHaveBeenLastCalledWith({
      key: "ai_review_help",
      enabled: true,
      base: "v2",
    });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("[P3-02b] a refused or lost switch goes back to what is stored", async () => {
    vi.mocked(flags.setFeatureFlag)
      .mockResolvedValueOnce({ ok: false, error: { code: "FORBIDDEN", message: "Not allowed." } })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<ReviewHelpCard card={CARD} />);
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
    });
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Not allowed.", "error");
    });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(UNREACHABLE, "error");
    });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(toggle()).toBeEnabled();
  });

  it("[P3-02b] the number: 1 to 20 checked in the form, saved, and kept for a retry when the save is lost", async () => {
    vi.mocked(actions.setReviewHelpDailyAction)
      .mockResolvedValueOnce({ ok: true, data: { from: null, to: 12 } })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<ReviewHelpCard card={CARD} />);
    await waitFor(() => {
      expect(field()).toBeEnabled();
    });
    for (const bad of ["0", "21", "3.5", ""]) {
      fireEvent.change(field(), { target: { value: bad } });
      save();
      expect(await screen.findByText("Enter a whole number from 1 to 20.")).toBeVisible();
    }
    expect(actions.setReviewHelpDailyAction).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: "12" } });
    save();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        "Review help set to 12 drafts per customer a day.",
        "success",
      );
    });
    expect(actions.setReviewHelpDailyAction).toHaveBeenCalledWith({ perUser: 12 });
    fireEvent.change(field(), { target: { value: "7" } });
    save();
    expect(await screen.findByText(UNREACHABLE)).toBeVisible();
    expect(field()).toHaveValue("7");
  });

  it("[P3-02b] an unchanged stored number isn't saved again", async () => {
    render(<ReviewHelpCard card={{ ...CARD, stored: true }} />);
    await waitFor(() => {
      expect(field()).toBeEnabled();
    });
    save();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("That's the number already.", "info");
    });
    expect(actions.setReviewHelpDailyAction).not.toHaveBeenCalled();
  });

  it("[P3-02b] a moderator sees the state and the number, and nothing to change", () => {
    render(
      <ReviewHelpCard
        card={{ ...CARD, flag: flag({ stored: false, on: false }), perUser: 1, editable: false }}
      />,
    );
    expect(screen.getByTestId("review-help-state")).toHaveTextContent("off");
    expect(screen.getByTestId("review-help-daily")).toHaveTextContent("1 draft per customer a day");
    expect(screen.getByTestId("review-help-read-only")).toBeVisible();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("[P5-14] forced off by the server's environment: it says off and why, and the switch is locked", () => {
    const forced = flag({ env: false, on: false });
    const { rerender } = render(<ReviewHelpCard card={{ ...CARD, flag: forced }} />);
    expect(screen.getByTestId("review-help-state")).toHaveTextContent("off");
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(toggle()).toBeDisabled();
    expect(toggle()).toHaveAccessibleDescription(/FLAG_AI_REVIEW_HELP=false/);
    rerender(<ReviewHelpCard card={{ ...CARD, flag: forced, editable: false }} />);
    expect(screen.getByTestId("flag-note-ai_review_help")).toHaveTextContent(
      "This server sets FLAG_AI_REVIEW_HELP=false, which wins over this switch; change it there. The stored setting is on.",
    );
  });
});
