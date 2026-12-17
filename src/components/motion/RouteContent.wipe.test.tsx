// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerWipeStage, settleWipe, wipeBack } from "@/lib/motion/wipe-stage";
import { RouteContent } from "./RouteContent";

let pathname = "/shops/1";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
const playing = {
  onfinish: null,
  finished: new Promise(() => undefined),
  cancel: () => undefined,
  finish: () => undefined,
};
vi.mock("@/lib/motion/anim", () => ({ anim: () => playing, reducedMotionNow: () => false }));
vi.mock("@/lib/motion/fx", () => ({ burst: () => undefined }));

describe("[PD-08] the Wallet returning into the covered page (KI-378)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    Object.assign(HTMLElement.prototype, { animate: () => playing, getAnimations: () => [] });
    pathname = "/shops/1";
  });
  afterEach(() => {
    settleWipe();
    registerWipeStage(null);
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    for (const k of ["animate", "getAnimations"]) Reflect.deleteProperty(HTMLElement.prototype, k);
  });

  const page = (inner: React.ReactNode): React.JSX.Element => (
    <>
      <main id="main">
        <RouteContent>{inner}</RouteContent>
      </main>
      <div data-testid="stage" hidden>
        <div className="m-wipe" />
      </div>
    </>
  );

  // `RouteContent` is one element that outlives the navigation: the Wallet arrives inside the node `wipeBack` covered.
  for (const [when, wait] of [
    ["before inert lands", 0],
    ["after it", 400],
  ] as const)
    it(`[PD-08] the Wallet commits ${when}: its heading has the focus, and the page is live`, async () => {
      const { rerender, getByText, getByTestId } = render(page(<button>Back</button>));
      registerWipeStage(getByTestId("stage"));
      const back = getByText("Back");
      back.focus();
      expect(wipeBack("/wallet", { clientX: 5, clientY: 5 }, back)).toBe(true);
      vi.advanceTimersByTime(wait);
      pathname = "/wallet";
      rerender(page(<h1>Your Wallet</h1>));
      await Promise.resolve(); // the heading may wait for a MutationObserver
      const heading = getByText("Your Wallet");
      expect(document.activeElement).toBe(heading);
      vi.advanceTimersByTime(400);
      expect(document.activeElement).toBe(heading);
      expect(heading.closest<HTMLElement>("[data-route-content]")?.inert).not.toBe(true);
    });
});
