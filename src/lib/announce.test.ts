// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAID_MS, say, watchStatuses } from "./announce";

/** What each region said, read through the closed shadow roots. */
const roots: { host: Element; root: ShadowRoot }[] = [];
const heard = (): { text: string; in: string }[] =>
  roots
    .filter((r) => r.host.isConnected && r.root.textContent !== "")
    .map((r) => ({ text: r.root.textContent, in: r.host.parentElement?.tagName ?? "" }));
/** Mutation observers report on a microtask. */
const settle = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
const attach = Element.prototype.attachShadow;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
    const root = attach.call(this, init);
    roots.push({ host: this, root });
    return root;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  roots.length = 0;
});

describe("say [P5-09]", () => {
  it("adds its region empty, fills it, and takes it away once read", async () => {
    say("Link copied.");
    expect(roots[0]?.host.isConnected).toBe(true);
    expect(heard()).toEqual([]);
    await settle(150);
    expect(heard()).toEqual([{ text: "Link copied.", in: "BODY" }]);
    expect(document.body.textContent).toBe(""); // nothing for a query, or a reader further down, to find
    await settle(SAID_MS);
    expect(document.querySelector("moz-say")).toBeNull();
  });

  it("speaks inside the dialog on top, and waits for one that is closing", async () => {
    document.body.innerHTML = `<dialog open data-state="open"></dialog>`;
    const dialog = document.querySelector("dialog")!;
    say("In the dialog");
    await settle(150);
    expect(heard()).toEqual([{ text: "In the dialog", in: "DIALOG" }]);
    await settle(SAID_MS);

    dialog.dataset["state"] = "closing";
    say("Removed.");
    await settle(300);
    expect(heard()).toEqual([]);
    dialog.remove();
    await settle(300);
    expect(heard()).toEqual([{ text: "Removed.", in: "BODY" }]);
  });

  it("is not lost when the dialog goes just after", async () => {
    for (const close of [
      (d: HTMLElement) => {
        d.remove();
      },
      (d: HTMLElement) => {
        d.dataset["state"] = "closing";
        setTimeout(() => {
          d.remove();
        }, 200);
      },
    ]) {
      document.body.innerHTML = `<dialog open data-state="open"></dialog>`;
      say("Saved.");
      close(document.querySelector("dialog")!);
      await settle(600);
      expect(heard()).toEqual([{ text: "Saved.", in: "BODY" }]);
      await settle(SAID_MS);
    }
  });
});

describe("watchStatuses [P5-09]", () => {
  let stop: () => void;
  beforeEach(() => {
    document.body.innerHTML = `<main></main>`;
    stop = watchStatuses();
  });
  afterEach(() => {
    stop();
  });
  const add = (html: string): void => {
    document.querySelector("main")!.insertAdjacentHTML("beforeend", html);
  };

  it("says a status that arrives filled, once, with the region itself quiet meanwhile", async () => {
    add(`<section><p role="status">Photo added.</p></section>`);
    await settle(0);
    const status = document.querySelector('[role="status"]')!;
    expect(status.getAttribute("aria-live")).toBe("off");
    await settle(130);
    expect(status.hasAttribute("aria-live")).toBe(false); // its next change is heard from itself
    await settle(130);
    expect(heard()).toEqual([{ text: "Photo added.", in: "BODY" }]);
    await settle(5_000);
    expect(roots).toHaveLength(1);
  });

  it("keeps a region's own aria-live, and says a region inside another once", async () => {
    add(
      `<div role="status" aria-live="polite">Saved <span aria-live="polite">just now</span></div>`,
    );
    await settle(300);
    expect(heard()).toEqual([{ text: "Saved just now", in: "BODY" }]);
    expect(document.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");
  });

  it.each([
    ["an empty one, whose text comes later", `<p role="status"></p>`],
    ["one inside an error, which is read whole", `<p role="alert">No <b role="status">x</b></p>`],
    ["a new page, read from its heading", `<div><h1>Offers</h1><p role="status">Ended</p></div>`],
    ["a dialog, which reads itself", `<dialog open><p role="status">Note</p></dialog>`],
  ])("leaves alone %s", async (_what, html) => {
    add(html);
    await settle(1_000);
    expect(roots).toHaveLength(0);
  });

  it("says a toast inside the dialog that is open, and leaves it to its own regions with none", async () => {
    const toast = `<li class="m-toast"><span data-part="message">That didn't save.</span><button>Dismiss</button></li>`;
    add(toast);
    await settle(300);
    expect(heard()).toEqual([]);
    document.body.insertAdjacentHTML("beforeend", `<dialog open data-state="open"></dialog>`);
    add(toast);
    await settle(300);
    expect(heard()).toEqual([{ text: "That didn't save.", in: "DIALOG" }]);
  });

  it("says nothing for a skeleton the page replaced at once", async () => {
    add(`<p role="status" id="s">Loading</p>`);
    await settle(50);
    document.getElementById("s")?.remove();
    await settle(1_000);
    expect(roots).toHaveLength(0);
  });
});
