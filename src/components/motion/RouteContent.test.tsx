// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { focusNewPage } from "@/lib/focus-page";
import { cardToReturnTo, isOpenedCard, rememberOpenedCard } from "@/lib/opened-card";

describe("[P1-18] focus after a client navigation (P1-B close QA L4)", () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<nav><a id="dock" href="/offers">Offers</a></nav>' +
      '<div data-route-content><h1 id="title">Brew &amp; Bloom</h1><a href="#">Join</a></div>';
  });
  const content = (): HTMLElement => document.querySelector<HTMLElement>("[data-route-content]")!;

  it("[P1-18] focus lost with the old page goes to the new page's heading, focusable from script only", () => {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    focusNewPage(content());
    const title = document.getElementById("title");
    expect(document.activeElement).toBe(title);
    expect(title?.getAttribute("tabindex")).toBe("-1");
  });

  it("[P1-18] focus still on the page (the dock link that was pressed) stays where it is", () => {
    const dock = document.getElementById("dock")!;
    dock.focus();
    focusNewPage(content());
    expect(document.activeElement).toBe(dock);
    expect(document.getElementById("title")?.hasAttribute("tabindex")).toBe(false);
  });

  it("[P1-18] a page streamed in after its skeleton: the heading gets focus when it arrives, if focus is still lost", async () => {
    content().innerHTML = "<p>Loading…</p>";
    const stop = focusNewPage(content());
    expect(document.activeElement).toBe(document.body);
    content().innerHTML = '<h1 id="late">Brew &amp; Bloom</h1>';
    await Promise.resolve(); // MutationObserver callbacks run as a microtask
    expect(document.activeElement).toBe(document.getElementById("late"));
    stop();
  });

  it("[P1-18] a heading that arrives after the user moved focus, or after the next navigation, takes nothing", async () => {
    content().innerHTML = "<p>Loading…</p>";
    focusNewPage(content());
    const dock = document.getElementById("dock")!;
    dock.focus();
    content().innerHTML = "<h1>Brew &amp; Bloom</h1>";
    await Promise.resolve();
    expect(document.activeElement).toBe(dock);

    dock.blur();
    content().innerHTML = "<p>Loading…</p>";
    const stop = focusNewPage(content());
    stop(); // the next navigation
    content().innerHTML = "<h1>Brew &amp; Bloom</h1>";
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
  });

  it("[P1-18] content still inert from a Wallet card's wipe: the heading gets focus once the wipe lifts inert, not before", async () => {
    // CI 45952507494 (WebKit iphone14): focus() on an inert heading is ignored, and the wipe lifts inert only after
    // focusNewPage ran, so focus stayed on <body> whenever the shop rendered without its skeleton.
    (document.activeElement as HTMLElement | null)?.blur();
    content().setAttribute("inert", "");
    const stop = focusNewPage(content());
    expect(document.activeElement, "no focus into an inert page").toBe(document.body);
    content().removeAttribute("inert"); // openWipe → unsink
    await Promise.resolve();
    expect(document.activeElement).toBe(document.getElementById("title"));
    stop();
  });
});

describe("[P5-14] back on the Wallet, the card that was opened has the focus", () => {
  const WALLET =
    '<h1 id="title">Wallet</h1><a class="m-wcard" id="a" href="/shops/a">A</a><a class="m-wcard" id="b" href="/shops/b">B</a>';
  const scrolled = vi.fn();
  let box = { top: 100, bottom: 200 };
  const content = (): HTMLElement => document.querySelector<HTMLElement>("[data-route-content]")!;
  const focused = (): string => document.activeElement?.id ?? "";
  const arrive = async (html: string): Promise<void> => {
    content().innerHTML = html;
    await Promise.resolve();
  };
  beforeEach(() => {
    document.body.innerHTML = `<button id="dock"></button><div data-route-content>${WALLET}</div>`;
    box = { top: 100, bottom: 200 };
    scrolled.mockClear();
    HTMLElement.prototype.scrollIntoView = scrolled;
    HTMLElement.prototype.getBoundingClientRect = () => box as DOMRect;
  });

  it("[P5-14] the card gets it, without a scroll when it is on screen", () => {
    focusNewPage(content(), "/shops/b");
    expect(focused()).toBe("b");
    expect(scrolled).not.toHaveBeenCalled();
  });

  it.each([
    ["below", { top: 900, bottom: 1_000 }],
    ["above", { top: -50, bottom: 50 }],
  ])("[P5-14] a card %s the screen comes into view at once, never smoothly", (_, at) => {
    box = at;
    focusNewPage(content(), "/shops/b");
    expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: "center", behavior: "instant" });
  });

  it("[P5-14] a card that streams in later, or a shop that has left the Wallet: the heading has it meanwhile", async () => {
    content().innerHTML = "<p>Loading…</p>";
    const stop = focusNewPage(content(), "/shops/b");
    await arrive('<h1 id="title">Wallet</h1>');
    expect(focused()).toBe("title");
    content().insertAdjacentHTML("beforeend", '<a class="m-wcard" id="b" href="/shops/b">B</a>');
    await Promise.resolve();
    expect(focused()).toBe("b");
    stop();
    (document.activeElement as HTMLElement).blur();
    const stopGone = focusNewPage(content(), "/shops/gone");
    expect(focused()).toBe("title");
    stopGone();
  });

  it.each(["pointerdown", "keydown", "wheel", "touchmove"])(
    "[P5-14] a %s before the card is there: the person is not moved, the heading still gets lost focus",
    async (type) => {
      content().innerHTML = "<p>Loading…</p>";
      const stop = focusNewPage(content(), "/shops/b");
      document.body.dispatchEvent(new Event(type, { bubbles: true }));
      await arrive(WALLET);
      expect(focused()).toBe("title");
      expect(scrolled).not.toHaveBeenCalled();
      stop();
    },
  );

  it("[P5-14] focus that is elsewhere stays there", () => {
    document.getElementById("dock")?.focus();
    focusNewPage(content(), "/shops/b");
    expect(focused()).toBe("dock");
  });

  it("[P5-14] the card is remembered on its shop's pages and the Wallet, and forgotten on any other", () => {
    rememberOpenedCard("http://localhost:3000/shops/a?from=wallet");
    expect(cardToReturnTo("/shops/a")).toBeNull();
    expect(cardToReturnTo("/shops/a/reviews")).toBeNull();
    expect(cardToReturnTo("/wallet")).toBe("/shops/a");
    expect(isOpenedCard("/shops/a")).toBe(true);
    cardToReturnTo("/shops/ab");
    expect(cardToReturnTo("/wallet")).toBeNull();
    expect(isOpenedCard("/shops/a")).toBe(false);
  });
});
