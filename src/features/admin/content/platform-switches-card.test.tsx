// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as actions from "@/features/flags/actions";
import {
  FLAG_STALE_MESSAGE,
  FLAG_STOP,
  type FlagState,
  PLATFORM_SWITCH_KEYS,
} from "@/lib/flag-switches";
import { PlatformSwitchesCard } from "./PlatformSwitchesCard";

const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/features/flags/actions", () => ({ setFeatureFlag: vi.fn() }));

/** fu-A-switches: the card's own behaviour; the server's rules: tests/integration/platform-switches.test.ts. */
type Key = (typeof PLATFORM_SWITCH_KEYS)[number];
const LABEL: Record<Key, string> = {
  marketplace: "Market",
  game_rewards: "Game rewards",
  game_paused: "Pause Stack the Gold",
  broadcasts_paused: "Pause broadcasts",
};
const flags = (over: Partial<Record<Key, Partial<FlagState>>> = {}): FlagState[] =>
  PLATFORM_SWITCH_KEYS.map((key) => {
    const on = key === "marketplace" || key === "game_rewards";
    return { key, stored: on, env: null, problem: null, on, version: `${key}-1`, ...over[key] };
  });
const toggle = (key: Key): HTMLElement => screen.getByRole("switch", { name: LABEL[key] });
const state = (key: Key): HTMLElement => screen.getByTestId(`platform-switch-state-${key}`);
const confirm = (key: Key): HTMLElement => screen.getByTestId(`platform-switch-${key}-confirm`);
const answer = (key: Key, enabled: boolean, version: string) => ({
  ok: true as const,
  data: { key, enabled, from: !enabled, version },
});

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

describe("[P5-14] platform switches card", () => {
  it.each([
    ["marketplace", /answers “not found” at once.*Appeals stay open/],
    ["game_rewards", /still waiting to be paid are refused for good/],
    ["game_paused", /game in progress can't submit its score/],
    ["broadcasts_paused", /what was sent can't be taken back/],
  ] as const)(
    "[P5-14] stopping %s says what is lost, and sends nothing before the yes",
    async (key, words) => {
      const stop = key === "game_paused" || key === "broadcasts_paused";
      vi.mocked(actions.setFeatureFlag).mockResolvedValue(answer(key, stop, "next"));
      render(<PlatformSwitchesCard flags={flags()} editable />);
      await waitFor(() => {
        expect(toggle(key)).toBeEnabled();
      });
      fireEvent.click(toggle(key));
      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(actions.setFeatureFlag).not.toHaveBeenCalled();
      expect(toggle(key)).toHaveAttribute("aria-checked", String(!stop));
      fireEvent.click(confirm(key));
      await waitFor(() => {
        expect(toggle(key)).toHaveAttribute("aria-checked", String(stop));
      });
      expect(actions.setFeatureFlag).toHaveBeenCalledExactlyOnceWith({
        key,
        enabled: stop,
        base: `${key}-1`,
      });
      expect(state(key)).toHaveTextContent(stop ? /^paused$/ : /^off$/);
      expect(refresh).toHaveBeenCalledOnce();
    },
  );

  it("[P5-14] off, then on again before the page refreshed: the second change names the first one's version", async () => {
    vi.mocked(actions.setFeatureFlag)
      .mockResolvedValueOnce(answer("marketplace", false, "m-2"))
      .mockResolvedValueOnce(answer("marketplace", true, "m-3"));
    const { rerender } = render(<PlatformSwitchesCard flags={flags()} editable />);
    await waitFor(() => {
      expect(toggle("marketplace")).toBeEnabled();
    });
    for (const on of ["false", "true"]) {
      fireEvent.click(toggle("marketplace"));
      await screen.findByText(on === "true" ? "Turn the Market on?" : "Turn the Market off?");
      fireEvent.click(confirm("marketplace"));
      await waitFor(() => {
        expect(toggle("marketplace")).toHaveAttribute("aria-checked", on);
      });
    }
    expect(actions.setFeatureFlag).toHaveBeenLastCalledWith({
      key: "marketplace",
      enabled: true,
      base: "m-2",
    });
    // The refreshed page brings someone else's later stop: the page decides again.
    rerender(
      <PlatformSwitchesCard
        flags={flags({ marketplace: { stored: false, on: false, version: "m-4" } })}
        editable
      />,
    );
    expect(toggle("marketplace")).toHaveAttribute("aria-checked", "false");
  });

  it("[P5-14] changed elsewhere: said, refreshed, the dialog closed; a refusal stays in the dialog", async () => {
    const legal = "Game rewards can't be turned on until the Game Rules page is live.";
    vi.mocked(actions.setFeatureFlag)
      .mockResolvedValueOnce({ ok: false, error: { code: "CONFLICT", message: legal } })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "CONFLICT", message: FLAG_STALE_MESSAGE },
      });
    render(
      <PlatformSwitchesCard
        flags={flags({ game_rewards: { stored: false, on: false } })}
        editable
      />,
    );
    await waitFor(() => {
      expect(toggle("game_rewards")).toBeEnabled();
    });
    fireEvent.click(toggle("game_rewards"));
    await screen.findByText("Turn game rewards on?");
    fireEvent.click(confirm("game_rewards"));
    expect(await screen.findByTestId("platform-switch-game_rewards-error")).toHaveTextContent(
      legal,
    );
    fireEvent.click(confirm("game_rewards"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(FLAG_STALE_MESSAGE, "error");
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(toggle("game_rewards")).toHaveAttribute("aria-checked", "false");
  });

  it("[P5-14] the environment wins: the switch is locked, shows what is in effect and says why", () => {
    render(
      <PlatformSwitchesCard
        flags={flags({
          marketplace: { env: false, on: false },
          game_rewards: { env: true, stored: false, on: false },
        })}
        editable
      />,
    );
    expect(toggle("marketplace")).toBeDisabled();
    expect(toggle("marketplace")).toHaveAttribute("aria-checked", "false");
    expect(toggle("marketplace")).toHaveAccessibleDescription(/FLAG_MARKETPLACE=false/);
    expect(state("game_rewards")).toHaveTextContent("off");
    expect(toggle("game_rewards")).toBeDisabled();
    expect(screen.getByTestId("flag-note-game_rewards")).toHaveTextContent(
      "nothing is paid for new games while the stored setting is off",
    );
  });

  it.each([
    ["game_rewards", true, true, /background worker pays.*if it has the same setting of its own/],
    ["game_rewards", false, true, /new games earn nothing.*also stops the background worker/],
    ["broadcasts_paused", false, false, /only the background worker sends broadcasts/],
    ["broadcasts_paused", true, false, /only the background worker sends broadcasts/],
  ] as const)(
    "[P5-14] %s with the web server's setting %s: a stop that would work can still be pressed",
    async (key, env, stored, words) => {
      const stop = FLAG_STOP[key];
      vi.mocked(actions.setFeatureFlag).mockResolvedValue(answer(key, stop, "next"));
      render(
        <PlatformSwitchesCard flags={flags({ [key]: { env, stored, on: false } })} editable />,
      );
      await waitFor(() => {
        expect(toggle(key)).toBeEnabled();
      });
      expect(toggle(key)).toHaveAttribute("aria-checked", String(stored));
      expect(screen.getByTestId(`flag-note-${key}`)).toHaveTextContent(words);
      fireEvent.click(toggle(key));
      fireEvent.click(confirm(key));
      // Stopped: starting again waits for the server's setting to go.
      await waitFor(() => {
        expect(toggle(key)).toBeDisabled();
      });
      // The state says the stop too, whatever this server's own setting is.
      expect(toggle(key)).toHaveAttribute("aria-checked", String(stop));
      expect(state(key)).toHaveTextContent(key === "broadcasts_paused" ? /^paused$/ : /^off$/);
      expect(actions.setFeatureFlag).toHaveBeenCalledExactlyOnceWith({
        key,
        enabled: stop,
        base: `${key}-1`,
      });
    },
  );

  it("[P5-14] a legal page isn't live: off stays locked with the reason; one left on can still be turned off", async () => {
    const problem = "The marketplace can't be turned on until its legal pages are live.";
    const { rerender } = render(
      <PlatformSwitchesCard
        flags={flags({ marketplace: { problem, stored: false, on: false } })}
        editable
      />,
    );
    expect(toggle("marketplace")).toBeDisabled();
    expect(screen.getByTestId("flag-note-marketplace")).toHaveTextContent(problem);
    rerender(
      <PlatformSwitchesCard flags={flags({ marketplace: { problem, on: false } })} editable />,
    );
    expect(state("marketplace")).toHaveTextContent("off");
    await waitFor(() => {
      expect(toggle("marketplace")).toBeEnabled();
    });
    fireEvent.click(toggle("marketplace"));
    expect(await screen.findByText("Turn the Market off?")).toBeInTheDocument();
  });

  it("[P5-14] a moderator sees every state and nothing to press", () => {
    render(<PlatformSwitchesCard flags={flags()} editable={false} />);
    const card = within(screen.getByTestId("platform-switches"));
    expect(card.queryByRole("switch")).toBeNull();
    expect(card.queryByRole("button")).toBeNull();
    expect(state("marketplace")).toHaveTextContent("on");
    expect(state("broadcasts_paused")).toHaveTextContent("not paused");
    expect(card.getByTestId("platform-switches-read-only")).toBeInTheDocument();
  });
});
