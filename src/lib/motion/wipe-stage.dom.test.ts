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
const animated = vi.fn<(el: unknown) => void>();
let reduced = false;
vi.mock("./anim", () => ({
  anim: (el: unknown) => {
    animated(el);
    return playing;
  },
  reducedMotionNow: () => reduced,
}));

const { openWipe, registerWipeStage, returnWipe, settleWipe, startWipe, wipeBack } =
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
      '<ul id="list"><li>On screen</li><li>Just below</li><li>Below 1</li><li>Below 2</li></ul><footer>Below 3</footer></div></main>' +
      '<div id="stage" hidden><div class="m-wipe"></div></div>';
    const stage = document.getElementById("stage")!;
    const content = document.querySelector<HTMLElement>("[data-route-content]")!;
    for (const el of [stage, content]) Object.assign(el, { getAnimations: () => [] });
    const list = document.getElementById("list")!;
    list.style.display = "grid";
    Object.defineProperty(list, "offsetHeight", { value: 900 });
    Object.defineProperty(content, "offsetHeight", { value: 1200 });
    const below = Math.ceil(window.innerHeight * 1.1);
    // "Just below" is off the screen, but a Wallet copy sinking to .92 pulls it in (up to 1.061 screens down).
    const tops = [window.innerHeight - 10, window.innerHeight * 1.06, below, below + 100];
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

  it("[PD-08] the closing copy holds what is on screen (and what a sink pulls in) and nothing further down; the page itself is whole", () => {
    const { content, back } = mountShop();
    expect(wipeBack("/wallet", { clientX: 10, clientY: 10 }, back)).toBe(true);
    const copy = document.querySelector<HTMLElement>("[data-wipe-clone]")!;
    expect(copy.textContent).toBe("BackOn screenJust below");
    expect(content.textContent).toBe("BackOn screenJust belowBelow 1Below 2Below 3");
    // What lost its end keeps its height, and a grid's rows don't stretch into the spare part of it.
    const list = copy.querySelector("ul")!;
    expect([copy.style.minHeight, copy.style.alignContent]).toEqual(["1200px", ""]);
    expect([list.style.minHeight, list.style.alignContent]).toEqual(["900px", "start"]);
    expect(content.style.minHeight).toBe("");
  });

  it("[PD-08] from the press itself the covered page takes no press and no key, and a second press starts nothing", () => {
    const { content, back } = mountShop();
    const reached = vi.fn<(type: string) => void>();
    for (const type of ["pointerdown", "mousedown", "click", "contextmenu", "keydown"])
      content.addEventListener(type, () => {
        reached(type);
      });
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, back);
    const copy = document.querySelector<HTMLElement>("[data-wipe-clone]")!;
    const li = content.querySelector("li")!;
    const send = (el: Element, e: Event): boolean => el.dispatchEvent(e);
    const opts = { bubbles: true, cancelable: true };
    for (const type of ["pointerdown", "mousedown", "click", "contextmenu"])
      expect(send(li, new MouseEvent(type, opts)), `${type} is cancelled`).toBe(false);
    expect(content.inert, "a press leaves the restyle for after the frame").not.toBe(true);
    expect(wipeBack("/wallet", { clientX: 10, clientY: 10 }, back), "a second press").toBe(false);
    expect(document.querySelector("[data-wipe-clone]"), "the first copy closes on").toBe(copy);
    expect(copy.style.opacity).toBe("");

    expect(send(back, new KeyboardEvent("keydown", { ...opts, key: "Enter" }))).toBe(false);
    expect(content.inert, "a key brings inert forward").toBe(true);
    expect(send(back, new KeyboardEvent("keydown", { ...opts, key: "Tab" })), "Tab goes on").toBe(
      true,
    );
    const altLeft = new KeyboardEvent("keydown", { ...opts, key: "ArrowLeft", altKey: true });
    expect(send(back, altLeft), "browser back by keyboard").toBe(true);
    expect(reached).not.toHaveBeenCalled();

    const outside = document.getElementById("main")!;
    expect(send(outside, new MouseEvent("click", opts)), "the rest of the app is live").toBe(true);
  });

  it("[PD-08] a page that draws no frame goes inert all the same, and not once the Wallet is back", () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const { content, back } = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, back);
    vi.advanceTimersByTime(WIPE.back.ms);
    expect(content.inert).toBe(true);

    const again = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, again.back);
    returnWipe(again.content, "/wallet");
    vi.advanceTimersByTime(WIPE.ttlMs);
    expect(again.content.inert).toBe(false);
    vi.unstubAllGlobals();
  });

  it("[PD-08] focus can't settle on the covered page", () => {
    const { content, back } = mountShop();
    wipeBack("/wallet", { clientX: 10, clientY: 10 }, back);
    back.tabIndex = 0;
    back.focus();
    expect(document.activeElement).toBe(document.body);
    expect(content.inert).toBe(true);
  });

  it("[PD-08] every way out of the wipe back gives the page its input again", () => {
    const ways: Record<string, (content: HTMLElement, back: HTMLElement) => void> = {
      "the Wallet returns": (content) => void returnWipe(content, "/wallet"),
      "another page arrives": () => {
        settleWipe();
      },
      "nothing arrives (failed or offline)": () => vi.advanceTimersByTime(WIPE.ttlMs),
      "a new wipe starts": (_content, back) =>
        void startWipe("/shops/1", { clientX: 1, clientY: 1 }, back),
    };
    for (const [name, leave] of Object.entries(ways)) {
      const { content, back } = mountShop();
      const clicked = vi.fn();
      content.addEventListener("click", clicked);
      wipeBack("/wallet", { clientX: 10, clientY: 10 }, back);
      back.click();
      expect(clicked, `${name}: covered`).not.toHaveBeenCalled();
      leave(content, back);
      back.click();
      expect(clicked, `${name}: live again`).toHaveBeenCalledTimes(1);
      settleWipe();
      expect(wipeBack("/wallet", { clientX: 10, clientY: 10 }, back), `${name}: again`).toBe(true);
      settleWipe();
    }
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

describe("[P5-14] the shop's page arrives after the wipe's window (KI-508, a slow phone)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    playing = { onfinish: null, finished: new Promise(() => undefined), cancel: () => undefined };
    animated.mockClear();
  });
  afterEach(() => {
    reduced = false;
    settleWipe();
    registerWipeStage(null);
    playing = null;
    vi.useRealTimers();
  });

  /** The tap, the loading cover's commit, then `ms` later a bar streams in. Returns how often that bar was filled. */
  async function barAfter(ms: number, before?: (content: HTMLElement) => void): Promise<number> {
    const card = mount();
    const content = document.querySelector<HTMLElement>("[data-route-content]")!;
    Object.assign(content, { getAnimations: () => [] });
    expect(startWipe("/shops/1", { clientX: 10, clientY: 10 }, card)).toBe(true);
    expect(openWipe(content, "/shops/1")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(ms);
    before?.(content);
    const row = document.createElement("div");
    row.innerHTML = '<i data-wipe-bar style="transform: scaleX(0.72)"></i>';
    content.append(row);
    await vi.advanceTimersByTimeAsync(0);
    return animated.mock.calls.filter(([el]) => el === row.firstChild).length;
  }

  it("[P5-14] its bar still fills, once, whether it comes inside the window or after it", async () => {
    expect(await barAfter(300)).toBe(1);
    expect(await barAfter(2_500)).toBe(1);
  });

  it("[P5-14] nothing fills once the tap has expired, another page came, or reduced motion is on", async () => {
    expect(await barAfter(WIPE.ttlMs + 1)).toBe(0);
    expect(await barAfter(2_500, settleWipe)).toBe(0);
    expect(
      await barAfter(2_500, () => {
        reduced = true;
      }),
    ).toBe(0);
  });

  it("[P5-14] a bar that comes after the first one has filled, and the window is over, is left still", async () => {
    expect(
      await barAfter(300, (content) => {
        content.insertAdjacentHTML("beforeend", "<i data-wipe-bar></i>");
      }),
    ).toBe(1);
    const content = document.querySelector<HTMLElement>("[data-route-content]")!;
    await vi.advanceTimersByTimeAsync(1_500);
    animated.mockClear();
    content.insertAdjacentHTML("beforeend", "<i data-wipe-bar></i>");
    await vi.advanceTimersByTimeAsync(0);
    expect(animated).not.toHaveBeenCalled();
  });
});

describe("[P5-14] back to a card far down: the closing copy covers the header's place once the page scrolls", () => {
  const box = (top: number, height: number): DOMRect =>
    ({ top, left: 0, width: 390, height, right: 390, bottom: top + height }) as DOMRect;
  let scrolled = 0;
  let badge = 0;

  /** A shop page `at` px down, its 56 px header above <main> (none from 768px), the way back pressed. */
  function press(
    at = 0,
    header = '<header id="bar"><a data-testid="bell">Bell</a></header>',
  ): void {
    scrolled = at;
    const top = badge + (header ? 56 : 0);
    document.body.innerHTML =
      `${header}<main id="main"><div data-route-content><a id="back">Back</a></div></main>` +
      '<div id="stage" hidden><div class="m-wipe"></div></div>';
    const stage = document.getElementById("stage")!;
    const main = document.getElementById("main")!;
    const content = document.querySelector<HTMLElement>("[data-route-content]")!;
    for (const el of [stage, content]) Object.assign(el, { getAnimations: () => [] });
    for (const el of [main, content]) el.getBoundingClientRect = () => box(top - scrolled, 2000);
    const bar = document.getElementById("bar");
    if (bar) bar.getBoundingClientRect = () => box(badge - scrolled, 56);
    registerWipeStage(stage);
    expect(wipeBack("/wallet", null, document.getElementById("back")!)).toBe(true);
  }
  const scrollPage = (to: number): void => {
    scrolled = to;
    window.dispatchEvent(new Event("scroll"));
  };
  const stageTop = (): string => document.getElementById("stage")!.style.top;
  const copy = (): HTMLElement | null => document.querySelector("[data-wipe-clone]");
  const kept = (): HTMLElement | null | undefined => copy()?.querySelector("header");

  beforeEach(() => {
    vi.useFakeTimers();
    playing = { onfinish: null, finished: new Promise(() => undefined), cancel: () => undefined };
  });
  afterEach(() => {
    settleWipe();
    registerWipeStage(null);
    playing = null;
    badge = 0;
    vi.useRealTimers();
  });

  it("the stage takes the whole screen, the shop's copy stays put, the header's copy joins it in its old place", () => {
    press();
    expect([stageTop(), copy()?.style.top]).toEqual(["56px", "0px"]);
    scrollPage(500);
    expect([stageTop(), copy()?.style.top]).toEqual(["0px", "56px"]);
    expect([kept()?.style.top, kept()?.style.minHeight]).toEqual(["-56px", "56px"]);
    expect(kept()?.textContent).toBe("Bell");
    scrollPage(600);
    expect(copy()?.querySelectorAll("header"), "once").toHaveLength(1);
  });

  it("a header half scrolled away at the press keeps that place", () => {
    press(30);
    expect([stageTop(), copy()?.style.top]).toEqual(["26px", "0px"]);
    scrollPage(500);
    expect([stageTop(), copy()?.style.top, kept()?.style.top]).toEqual(["0px", "26px", "-56px"]);
  });

  it("the demo badge's row above the header (staging) is covered too, and only when it was on the screen", () => {
    badge = 40;
    press();
    scrollPage(500);
    expect([stageTop(), kept()?.style.top]).toEqual(["0px", "-56px"]);
    expect(kept()?.style.boxShadow).toBe("0 -40px 0 var(--pearl)");
    settleWipe();
    press(60);
    scrollPage(500);
    expect(kept()?.style.boxShadow).toBe("");
  });

  it("the header's copy is out of reach: no second id or test id, inside the inert, hidden copy", () => {
    press();
    scrollPage(500);
    expect(document.querySelectorAll("#bar")).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="bell"]')).toHaveLength(1);
    expect(kept()?.closest("[aria-hidden='true']")).toBe(copy());
    expect(copy()?.inert).toBe(true);
  });

  it("nothing changes while the page doesn't scroll down, or has no header (from 768px), or it was off the screen", () => {
    press();
    scrollPage(0);
    expect([stageTop(), kept()]).toEqual(["56px", null]);
    settleWipe();
    press(0, "");
    scrollPage(500);
    expect([stageTop(), kept()]).toEqual(["0px", null]);
    settleWipe();
    press(300);
    scrollPage(500);
    expect([stageTop(), kept()]).toEqual(["0px", null]);
  });

  it("the wipe over, a scroll moves nothing any more", () => {
    press();
    (playing as { onfinish: () => void }).onfinish(); // the circle has closed
    scrollPage(500);
    expect([stageTop(), copy()]).toEqual(["56px", null]);
  });
});
