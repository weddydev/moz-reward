// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const burst = vi.fn<(...a: unknown[]) => void>();
vi.mock("./fx", () => ({
  burst: (...a: unknown[]) => {
    burst(...a);
  },
}));
// The way back's copy stays on the stage only while its animation runs: `playing` hands it one that never ends.
let playing: object | null = null;
vi.mock("./anim", () => ({ anim: () => playing, reducedMotionNow: () => false }));

const { registerWipeStage, returnWipe, settleWipe, startWipe, wipeBack } =
  await import("./wipe-stage");
const { WIPE } = await import("./wipe");

function mount(): HTMLElement {
  document.body.innerHTML =
    '<main id="main"><div data-route-content><a id="card" href="/shops/1">Card</a></div></main>' +
    '<div id="stage" hidden><div class="m-wipe"></div></div>';
  const stage = document.getElementById("stage")!;
  // jsdom has no Web Animations API; the stage only asks for its running animations to cancel them.
  Object.assign(stage, { getAnimations: () => [] });
  registerWipeStage(stage);
  return document.getElementById("card")!;
}

describe("[P1-18] gold wipe sparks (FOLLOWUPS, P1-B close code review L4)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    burst.mockClear();
  });
  afterEach(() => {
    settleWipe();
    registerWipeStage(null);
    vi.useRealTimers();
  });

  it("[P1-18] the sparks fly once, at their delay, when the wipe runs", () => {
    const card = mount();
    expect(startWipe("/shops/1", { clientX: 10, clientY: 10 }, card)).toBe(true);
    vi.advanceTimersByTime(WIPE.sparks.delayMs - 1);
    expect(burst, "no sparks before the delay").not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(burst, "one spark burst at the delay").toHaveBeenCalledTimes(1);
  });

  it("[P1-18] a dock tap or back before the sparks' delay leaves no sparks over the new page", () => {
    const card = mount();
    expect(startWipe("/shops/1", { clientX: 10, clientY: 10 }, card)).toBe(true);
    vi.advanceTimersByTime(WIPE.sparks.delayMs / 2);
    settleWipe();
    vi.advanceTimersByTime(WIPE.sparks.delayMs * 2);
    expect(burst, "the abandoned wipe's sparks were cancelled").not.toHaveBeenCalled();
  });
});

describe("[PD-08] the way back keeps its first task small (KI-378)", () => {
  const rect = (top: number): DOMRect =>
    ({ top, left: 0, width: 390, height: 100, right: 390, bottom: top + 100 }) as DOMRect;

  /** A shop page: a header with the back button, then a list whose later items start below the screen. */
  function mountShop(): { content: HTMLElement; back: HTMLElement } {
    document.body.innerHTML =
      '<main id="main"><div data-route-content><a id="back">Back</a>' +
      '<ul id="list"><li>On screen</li><li>Below 1</li><li>Below 2</li></ul><footer>Below 3</footer></div></main>' +
      '<div id="stage" hidden><div class="m-wipe"></div></div>';
    const stage = document.getElementById("stage")!;
    const content = document.querySelector<HTMLElement>("[data-route-content]")!;
    for (const el of [stage, content]) Object.assign(el, { getAnimations: () => [] });
    const below = window.innerHeight;
    const tops = [below - 10, below, below + 100];
    document.querySelectorAll("li").forEach((li, i) => {
      li.getBoundingClientRect = () => rect(tops[i] ?? 0);
    });
    document.querySelector("footer")!.getBoundingClientRect = () => rect(below + 200);
    registerWipeStage(stage);
    return { content, back: document.getElementById("back")! };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    playing = { onfinish: null, finished: new Promise(() => undefined), cancel: () => undefined };
  });
  afterEach(() => {
    settleWipe();
    registerWipeStage(null);
    playing = null;
    vi.useRealTimers();
  });

  it("[PD-08] the closing copy holds what is on screen and nothing that starts below it; the page itself is whole", () => {
    const { content, back } = mountShop();
    expect(wipeBack("/wallet", { clientX: 10, clientY: 10 }, back)).toBe(true);
    const copy = document.querySelector("[data-wipe-clone]");
    expect(copy?.textContent).toBe("BackOn screen");
    expect(content.textContent).toBe("BackOn screenBelow 1Below 2Below 3");
  });

  it("[PD-08] the page goes inert after the first frame, not in the press; the returning page is never left inert", () => {
    const { content, back } = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, back);
    expect(content.style.opacity).toBe("0");
    expect(content.inert).not.toBe(true);
    vi.advanceTimersByTime(50);
    expect(content.inert).toBe(true);

    const again = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, again.back);
    returnWipe(again.content, "/wallet");
    vi.advanceTimersByTime(50);
    expect(again.content.inert, "the page came back before the frame").toBe(false);

    const left = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, left.back);
    settleWipe();
    vi.advanceTimersByTime(50);
    expect(left.content.inert, "the wipe was abandoned before the frame").toBe(false);
  });
});
