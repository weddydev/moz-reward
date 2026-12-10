// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CELEBRATION_SAMPLES } from "@/features/dev/motion/CelebrationDemo";
import { CELEBRATION } from "@/lib/celebration";
import type * as Sound from "@/lib/sound";
import CelebrationMoment from "./CelebrationMoment";

const sound = vi.hoisted(() => ({ held: 0, holds: 0 }));
vi.mock("@/lib/sound", async (importOriginal) => {
  const real = await importOriginal<typeof Sound>();
  return {
    ...real,
    holdSoundBuild: () => {
      sound.holds += 1;
      sound.held += 1;
      const release = real.holdSoundBuild();
      let open = true;
      return () => {
        if (open) sound.held -= 1; // a second call is a no-op, as in the real release
        open = false;
        release();
      };
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/wallet",
}));

/**
 * P2-16 (C-130 follow-up): the dialog opens a frame after the mount (`openOnFrame`), and a frame-starved browser
 * (Linux WebKit, KI-10: ~1 frame a second after a load) can hold that frame back for a second or more. The
 * moment's timeline (the pour, then the unlock; the live region) starts from the open, so what the customer sees
 * starts at the beginning, never already unlocked (CI 47594632866, `celebrations.spec` "a tap skips…" on iphone14).
 */

// jsdom has no modal dialog, matchMedia or observers; only `open` matters here.
beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  class Quiet {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] {
      return [];
    }
  }
  vi.stubGlobal("ResizeObserver", Quiet);
  vi.stubGlobal("IntersectionObserver", Quiet);
});

let frames: FrameRequestCallback[];
beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames[id - 1] = () => {};
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const runFrames = (): void => {
  act(() => {
    for (const cb of frames.splice(0)) cb(performance.now());
  });
};

describe("[P2-16] celebration moment: the timeline starts when the dialog opens", () => {
  it("[P2-16] a held-back opening frame holds the pour and the live region; both start from the open", () => {
    render(<CelebrationMoment moment={CELEBRATION_SAMPLES.reward} onDone={() => {}} />);
    const moment = screen.getByTestId("celebration");
    expect(document.querySelector("dialog")?.open).toBe(false);
    // Far longer than the pour delay and the announcement, with no frame drawn: nothing has started.
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs + 2_000);
    });
    expect(moment.getAttribute("data-state")).toBe("rising");
    expect(screen.getByTestId("celebration-live").textContent).toBe("");
    runFrames();
    expect(document.querySelector("dialog")?.open).toBe(true);
    expect(moment.getAttribute("data-state")).toBe("rising");
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs);
    });
    expect(moment.getAttribute("data-state")).not.toBe("rising");
    expect(screen.getByTestId("celebration-live").textContent).not.toBe("");
  });
});

describe("[P3-14] celebration moment: the sound's first build waits for the whole moment", () => {
  it("[P4-06] holds the first AudioContext build from the commit, seen by a sibling layout effect before any paint", () => {
    sound.held = 0;
    sound.holds = 0;
    let heldAtLayout = -1;
    // Layout effects of siblings run in order after the moment's own: this one sees the hold before the browser
    // paints (and before any passive effect or idle callback could run).
    function Probe(): null {
      useLayoutEffect(() => {
        heldAtLayout = sound.held;
      }, []);
      return null;
    }
    render(
      <>
        <CelebrationMoment moment={CELEBRATION_SAMPLES.reward} onDone={() => {}} />
        <Probe />
      </>,
    );
    expect(heldAtLayout).toBe(1);
    expect(sound.holds).toBe(1);
  });

  it("[P4-06] keeps the hold through the gaps between steps and releases it when the timeline settles, not at unmount", () => {
    sound.held = 0;
    sound.holds = 0;
    const view = render(
      <CelebrationMoment moment={CELEBRATION_SAMPLES.reward} onDone={() => {}} />,
    );
    runFrames();
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs + 100); // the pour is under way: a gap between its steps
    });
    expect(sound.held).toBe(1);
    // The pour lands and the reward unlocks (a tap lands every step now, as the timeline's own end does).
    fireEvent.click(screen.getByTestId("celebration"));
    for (let i = 0; i < 4; i += 1) {
      runFrames();
      act(() => {
        vi.advanceTimersByTime(300);
      });
    }
    expect(screen.getByTestId("celebration").getAttribute("data-state")).toBe("unlocked");
    expect(sound.held).toBe(0); // released while the dialog is still open (its rays loop builds nothing)
    view.unmount();
    expect(sound.held).toBe(0); // the unmount's release is a no-op
  });

  it("[P4-06] a moment with no reward settles when the pour lands", () => {
    sound.held = 0;
    render(<CelebrationMoment moment={CELEBRATION_SAMPLES.credit} onDone={() => {}} />);
    runFrames();
    act(() => {
      vi.advanceTimersByTime(CELEBRATION.pourDelayMs);
    });
    fireEvent.click(screen.getByTestId("celebration"));
    for (let i = 0; i < 4; i += 1) {
      runFrames();
      act(() => {
        vi.advanceTimersByTime(300);
      });
    }
    expect(sound.held).toBe(0);
  });
});
