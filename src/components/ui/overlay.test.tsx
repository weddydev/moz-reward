// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { watchA11y } from "@/lib/a11y-watch";
import { BottomSheet } from "./BottomSheet";
import { tabbables, trapTab } from "./focus-trap";
import { Modal } from "./Modal";
import { __scrollLockCount } from "./scroll-lock";
import { SidePanel } from "./SidePanel";

// jsdom has no modal dialog; the browser behaviour that matters here is `open` and the `close` event.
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
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  document.documentElement.removeAttribute("style");
});

const KINDS = { modal: Modal, panel: SidePanel, sheet: BottomSheet } as const;
type Kind = keyof typeof KINDS;

function Harness({
  kind = "modal",
  children,
  hideTriggerWhenOpen = false,
  label = "Open",
  title = "Edit reward",
}: {
  kind?: Kind;
  children?: ReactNode;
  hideTriggerWhenOpen?: boolean;
  label?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const Overlay = KINDS[kind];
  return (
    <>
      {!(hideTriggerWhenOpen && open) && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          {label}
        </button>
      )}
      <Overlay
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={title}
        description="Changes apply straight away."
      >
        <button type="button">First action</button>
        {children ?? <button type="button">Last action</button>}
      </Overlay>
    </>
  );
}

/** Open via the trigger; the exit settles on the next microtask in jsdom (no running transitions). */
const openWith = (name = "Open"): void => {
  const trigger = screen.getByRole("button", { name });
  trigger.focus();
  fireEvent.click(trigger);
};
const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};
const key = (k: string, opts: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...opts });
};
const dialogs = (): HTMLDialogElement[] => [...document.querySelectorAll("dialog")];

describe.each(Object.keys(KINDS) as Kind[])("[P0-09] %s overlay", (kind) => {
  it("opens as a named, described dialog with focus on the dialog itself", () => {
    render(<Harness kind={kind} />);
    openWith();
    const dialog = screen.getByRole("dialog", { name: "Edit reward" });
    expect(dialog).toHaveProperty("open", true);
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe("Changes apply straight away.");
    expect(document.activeElement?.getAttribute("data-part")).toBe("panel");
    expect(dialog.dataset.state).toBe("open");
  });

  it("[P0-09] carries its own particle canvas, so a press's sparks inside it draw above it", () => {
    render(<Harness kind={kind} />);
    openWith();
    const dialog = screen.getByRole("dialog", { name: "Edit reward" });
    const canvas = dialog.querySelector(":scope > canvas.m-fx");
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute("aria-hidden")).toBe("true");
  });

  it("Tab and Shift+Tab cycle inside and never leave it", () => {
    render(<Harness kind={kind} />);
    openWith();
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByRole("button", { name: "Last action" });
    key("Tab");
    expect(document.activeElement).toBe(close);
    last.focus();
    key("Tab");
    expect(document.activeElement).toBe(close);
    key("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("Esc closes it, focus returns to the trigger and the page scrolls again", async () => {
    render(<Harness kind={kind} />);
    openWith();
    expect(document.documentElement.style.overflow).toBe("hidden");
    key("Escape");
    expect(dialogs()[0]?.dataset.state).toBe("closing");
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
    expect(document.documentElement.style.overflow).toBe("");
    expect(__scrollLockCount()).toBe(0);
  });

  it("the close button and a backdrop tap close it", async () => {
    render(<Harness kind={kind} />);
    openWith();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(dialogs()).toHaveLength(0);
    openWith();
    const backdrop = document.querySelector(".overlay-backdrop");
    expect(backdrop?.getAttribute("aria-hidden")).toBe("true");
    // A press right after opening is the tail of a double-click on the trigger: ignored.
    if (backdrop) fireEvent.click(backdrop);
    await settle();
    expect(dialogs()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 320));
    // The second click of a double-click is ignored however late a busy page delivers it.
    if (backdrop) fireEvent.click(backdrop, { detail: 2 });
    await settle();
    expect(dialogs()).toHaveLength(1);
    if (backdrop) fireEvent.click(backdrop);
    await settle();
    expect(dialogs()).toHaveLength(0);
  });

  it("[P5-14] a click on a toast that lies over the backdrop doesn't close it; one beside the toast does", async () => {
    render(<Harness kind={kind} />);
    openWith();
    await new Promise((resolve) => setTimeout(resolve, 320));
    const toast = document.createElement("li");
    toast.className = "m-toast";
    toast.getBoundingClientRect = () => new DOMRect(100, 500, 380, 56);
    document.body.append(toast);
    const backdrop = document.querySelector(".overlay-backdrop");
    if (!backdrop) throw new Error("no backdrop");
    fireEvent.click(backdrop, { clientX: 200, clientY: 520 });
    await settle();
    expect(dialogs()).toHaveLength(1);
    fireEvent.click(backdrop, { clientX: 200, clientY: 300 });
    await settle();
    expect(dialogs()).toHaveLength(0);
    toast.remove();
  });

  it("a browser-forced close (no exit) tidies up and tells the parent", async () => {
    render(<Harness kind={kind} />);
    openWith();
    act(() => {
      dialogs()[0]?.close();
    });
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(__scrollLockCount()).toBe(0);
    // The parent's state followed, so the trigger opens it again.
    openWith();
    expect(dialogs()).toHaveLength(1);
  });
});

describe("[P0-09] stacked overlays", () => {
  const Stack = ({ inner = "modal" as Kind }) => (
    <Harness>
      <Harness kind={inner} label="Open inner" title="Inner" />
    </Harness>
  );

  it("Esc closes the top one only; focus returns to its trigger inside the first", async () => {
    render(<Stack />);
    openWith();
    openWith("Open inner");
    expect(dialogs()).toHaveLength(2);
    key("Escape");
    await settle();
    expect(dialogs()).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Edit reward" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open inner" }));
    expect(document.documentElement.style.overflow).toBe("hidden");
    key("Escape");
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("the inner dialog is not inside the outer one's DOM (portal), so its keys never reach it", () => {
    render(<Stack inner="sheet" />);
    openWith();
    openWith("Open inner");
    const [outer, inner] = dialogs();
    expect(outer?.contains(inner ?? null)).toBe(false);
  });

  it("closing in either order leaves the page scrollable", async () => {
    render(<Stack />);
    openWith();
    openWith("Open inner");
    // Outer first: the parent unmounts both at once.
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0] as HTMLElement);
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(__scrollLockCount()).toBe(0);
    expect(document.documentElement.style.overflow).toBe("");
  });
});

describe.each(Object.keys(KINDS) as Kind[])("[P2-09] %s overlay initial focus", (kind) => {
  it("[P2-09] `initialFocus` wins over the element the browser's showModal() focused (the panel, tabindex -1)", () => {
    // Chromium's dialog focusing steps focus the first focusable area, the panel (tabindex -1), so the
    // "focus already inside" check skipped `initialFocus` and the step-up code field never got focus.
    const showModal = vi
      .spyOn(HTMLDialogElement.prototype, "showModal")
      .mockImplementation(function focusingShowModal(this: HTMLDialogElement) {
        this.setAttribute("open", "");
        this.querySelector<HTMLElement>("[tabindex]")?.focus();
      });
    try {
      const Overlay = KINDS[kind];
      function WithField() {
        const [open, setOpen] = useState(false);
        const field = useRef<HTMLInputElement>(null);
        return (
          <>
            <button
              type="button"
              onClick={() => {
                setOpen(true);
              }}
            >
              Open
            </button>
            <Overlay
              open={open}
              onClose={() => {
                setOpen(false);
              }}
              title="Confirm it's you"
              initialFocus={field}
            >
              <input ref={field} aria-label="Code" />
            </Overlay>
          </>
        );
      }
      render(<WithField />);
      openWith();
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Code" }));
    } finally {
      showModal.mockRestore();
    }
  });
});

describe.each(Object.keys(KINDS) as Kind[])(
  "[P2-09] %s overlay: the tail of a double tap",
  (kind) => {
    // P2-B close QA minor 4: a double tap on "Activate shop" opened the step-up dialog and the second tap, landing on
    // the backdrop (or the panel) that had just appeared under the finger, took focus off the code field.
    function WithField() {
      const Overlay = KINDS[kind];
      const [open, setOpen] = useState(false);
      const field = useRef<HTMLInputElement>(null);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open
          </button>
          <Overlay
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            title="Confirm it's you"
            initialFocus={field}
          >
            <input ref={field} aria-label="Code" />
            <button type="button">Other</button>
          </Overlay>
        </>
      );
    }

    it("[P2-09] a press on the backdrop or the panel right after opening puts focus back on `initialFocus`", async () => {
      render(<WithField />);
      openWith();
      const code = screen.getByRole("textbox", { name: "Code" });
      expect(document.activeElement).toBe(code);
      const panel = document.querySelector<HTMLElement>("[data-part=panel]");
      const backdrop = document.querySelector<HTMLElement>(".overlay-backdrop");
      // The browser moves focus to the nearest focusable ancestor of the press (the panel, tabindex -1) or the dialog.
      panel?.focus();
      if (backdrop) fireEvent.click(backdrop);
      expect(document.activeElement).toBe(code);
      panel?.focus();
      if (panel) fireEvent.click(panel);
      expect(document.activeElement).toBe(code);
      // A late second click of a double-click (detail 2) is a tail too.
      await new Promise((resolve) => setTimeout(resolve, 320));
      document.querySelector("dialog")?.focus();
      if (panel) fireEvent.click(panel, { detail: 2 });
      expect(document.activeElement).toBe(code);
      await settle();
      expect(dialogs()).toHaveLength(1);
    });

    it("[P2-09] a single press later, or one on a control, leaves focus where the user put it", async () => {
      render(<WithField />);
      openWith();
      const other = screen.getByRole("button", { name: "Other" });
      other.focus();
      fireEvent.click(other);
      expect(document.activeElement).toBe(other);
      await new Promise((resolve) => setTimeout(resolve, 320));
      const panel = document.querySelector<HTMLElement>("[data-part=panel]");
      panel?.focus();
      if (panel) fireEvent.click(panel);
      expect(document.activeElement).toBe(panel);
    });
  },
);

describe.each(Object.keys(KINDS) as Kind[])("[P1-18] %s overlay fallback focus", (kind) => {
  it("[P1-18] no trigger to return to: closing focuses `fallbackFocus` (a moment that opened by itself)", async () => {
    // P1-D close QA MINOR 7: the celebration opens with nothing focused, so Done/Esc left focus on <body>.
    const Overlay = KINDS[kind];
    function Moment() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <h1 id="page-title">Brew &amp; Bloom</h1>
          <Overlay
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            title="Gold added"
            fallbackFocus={() => document.getElementById("page-title")}
          >
            <button type="button">Done</button>
          </Overlay>
        </>
      );
    }
    (document.activeElement as HTMLElement | null)?.blur();
    render(<Moment />);
    expect(dialogs()).toHaveLength(1);
    key("Escape");
    await settle();
    expect(dialogs()).toHaveLength(0);
    const heading = screen.getByRole("heading", { name: "Brew & Bloom" });
    expect(document.activeElement).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("[P1-18] unmounted before its exit finished (the host's own timer won): focus still lands on `fallbackFocus`", async () => {
    // CI 45962514589 (iphone14): the celebration host unmounts the moment EXIT_MS after Done; on a loaded runner
    // the exit transition hadn't reported finished yet, so `finish` never ran and focus fell to <body>.
    const Overlay = KINDS[kind];
    const proto = HTMLElement.prototype as { getAnimations?: () => Animation[] };
    const had = proto.getAnimations;
    proto.getAnimations = () => [{ finished: new Promise<Animation>(() => {}) } as Animation];
    try {
      function Moment() {
        const [open, setOpen] = useState(true);
        const [mounted, setMounted] = useState(true);
        return (
          <>
            <h1 id="page-title">Brew &amp; Bloom</h1>
            <button
              type="button"
              onClick={() => {
                setMounted(false);
              }}
            >
              Unmount
            </button>
            {mounted ? (
              <Overlay
                open={open}
                onClose={() => {
                  setOpen(false);
                }}
                title="Gold added"
                fallbackFocus={() => document.getElementById("page-title")}
              >
                <button type="button">Done</button>
              </Overlay>
            ) : null}
          </>
        );
      }
      (document.activeElement as HTMLElement | null)?.blur();
      render(<Moment />);
      key("Escape");
      await settle();
      expect(dialogs()).toHaveLength(1); // still leaving: its exit never reports finished here
      fireEvent.click(screen.getByRole("button", { name: "Unmount", hidden: true }));
      await settle();
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Brew & Bloom" }));
    } finally {
      if (had) proto.getAnimations = had;
      else Reflect.deleteProperty(proto, "getAnimations");
    }
  });

  it("[P2-02] an exit that never reports finished (a frame-starved browser) still closes, after a guard", async () => {
    // CI 47515456720 (webkit, requests.spec): Linux WebKit drew no frame for > 5 s, so the panel's exit transition
    // never finished and the dialog sat in "closing" (KI-10). The close may not depend on frames alone.
    const proto = HTMLElement.prototype as { getAnimations?: () => Animation[] };
    const had = proto.getAnimations;
    proto.getAnimations = () => [{ finished: new Promise<Animation>(() => {}) } as Animation];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<Harness kind={kind} />);
      openWith();
      key("Escape");
      await settle();
      expect(dialogs()[0]?.dataset.state).toBe("closing"); // the exit is given its time first
      await act(async () => {
        vi.advanceTimersByTime(1000);
        await Promise.resolve();
      });
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
      expect(__scrollLockCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      if (had) proto.getAnimations = had;
      else Reflect.deleteProperty(proto, "getAnimations");
    }
  });

  it("[P2-02] reopened mid-exit: the guard of the old exit doesn't close the new open", async () => {
    const proto = HTMLElement.prototype as { getAnimations?: () => Animation[] };
    const had = proto.getAnimations;
    proto.getAnimations = () => [{ finished: new Promise<Animation>(() => {}) } as Animation];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<Harness kind={kind} />);
      openWith();
      key("Escape");
      await settle();
      expect(dialogs()[0]?.dataset.state).toBe("closing");
      fireEvent.click(screen.getByRole("button", { name: "Open", hidden: true }));
      await settle();
      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
      });
      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0]?.dataset.state).toBe("open");
    } finally {
      vi.useRealTimers();
      if (had) proto.getAnimations = had;
      else Reflect.deleteProperty(proto, "getAnimations");
    }
  });

  it("[P1-18] unmounted while still open (a route change): `fallbackFocus` is not called", async () => {
    const Overlay = KINDS[kind];
    const fallback = vi.fn(() => document.getElementById("page-title"));
    function Page({ show }: { show: boolean }) {
      return (
        <>
          <h1 id="page-title">Brew &amp; Bloom</h1>
          {show ? (
            <Overlay open onClose={() => {}} title="Gold added" fallbackFocus={fallback}>
              <button type="button">Done</button>
            </Overlay>
          ) : null}
        </>
      );
    }
    const { rerender } = render(<Page show />);
    rerender(<Page show={false} />);
    await settle();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("[P1-18] a trigger to return to wins over `fallbackFocus`", async () => {
    const Overlay = KINDS[kind];
    const fallback = vi.fn(() => document.getElementById("page-title"));
    function WithTrigger() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <h1 id="page-title">Brew &amp; Bloom</h1>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open
          </button>
          <Overlay
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            title="Gold added"
            fallbackFocus={fallback}
          >
            <button type="button">Done</button>
          </Overlay>
        </>
      );
    }
    render(<WithTrigger />);
    openWith();
    key("Escape");
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe.each(Object.keys(KINDS) as Kind[])("[P2-16] %s overlay `openOnFrame`", (kind) => {
  it("[P2-16] opens in the next animation frame, not in the commit that mounted it (C-130), then focuses as usual", () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    try {
      const Overlay = KINDS[kind];
      render(
        <Overlay open openOnFrame onClose={() => {}} title="Gold added">
          <button type="button">Done</button>
        </Overlay>,
      );
      const dialog = document.querySelector("dialog");
      // The commit leaves it closed: the document-wide restyle of `showModal()` lands in a frame of its own.
      expect(dialog?.open).toBe(false);
      expect(showModal).not.toHaveBeenCalled();
      expect(__scrollLockCount()).toBe(0);
      act(() => {
        for (const cb of frames.splice(0)) cb(performance.now());
      });
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(dialog?.open).toBe(true);
      expect(__scrollLockCount()).toBe(1);
      expect(document.activeElement?.getAttribute("data-part")).toBe("panel");
    } finally {
      raf.mockRestore();
      showModal.mockRestore();
    }
  });

  it("[P2-16] `onOpened` fires once, when showModal() ran (in that frame), not at the mount", () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const onOpened = vi.fn(() => {
      // The callback sees the dialog already open: a timeline started here starts with what is seen.
      expect(document.querySelector("dialog")?.open).toBe(true);
    });
    try {
      const Overlay = KINDS[kind];
      const { rerender } = render(
        <Overlay open openOnFrame onOpened={onOpened} onClose={() => {}} title="Gold added" />,
      );
      expect(onOpened).not.toHaveBeenCalled();
      act(() => {
        for (const cb of frames.splice(0)) cb(performance.now());
      });
      expect(onOpened).toHaveBeenCalledTimes(1);
      // A new callback identity (a parent re-render) neither re-opens nor calls it again.
      const next = vi.fn();
      rerender(<Overlay open openOnFrame onOpened={next} onClose={() => {}} title="Gold added" />);
      act(() => {
        for (const cb of frames.splice(0)) cb(performance.now());
      });
      expect(onOpened).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    } finally {
      raf.mockRestore();
    }
  });

  it("[P2-16] closed before its frame came: it never opens and leaves nothing locked", async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames[id - 1] = () => {};
    });
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    try {
      const Overlay = KINDS[kind];
      const { rerender } = render(
        <Overlay open openOnFrame onClose={() => {}} title="Gold added" />,
      );
      rerender(<Overlay open={false} openOnFrame onClose={() => {}} title="Gold added" />);
      await settle();
      act(() => {
        for (const cb of frames.splice(0)) cb(performance.now());
      });
      expect(showModal).not.toHaveBeenCalled();
      expect(__scrollLockCount()).toBe(0);
    } finally {
      raf.mockRestore();
      cancel.mockRestore();
      showModal.mockRestore();
    }
  });
});

describe("[P0-09] overlay edge cases", () => {
  it("a trigger clicked but never focused (Safari) still gets focus back", async () => {
    render(<Harness />);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(dialogs()).toHaveLength(1);
    key("Escape");
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
  });

  it("a trigger hidden by the press that opened it: closing leaves focus on the page, no error", async () => {
    render(<Harness hideTriggerWhenOpen />);
    openWith();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    key("Escape");
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });

  it("reopening mid-exit keeps the same dialog and goes back to open", async () => {
    function Flip() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen((o) => !o);
            }}
          >
            Toggle
          </button>
          <Modal
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            title="Flip"
          />
        </>
      );
    }
    render(<Flip />);
    const dialog = dialogs()[0];
    expect(dialog?.dataset.state).toBe("open");
    const toggle = screen.getByRole("button", { name: "Toggle", hidden: true });
    fireEvent.click(toggle);
    expect(dialog?.dataset.state).toBe("closing");
    // Reopened before the exit settles: the same dialog goes back to open and the pending close is dropped.
    fireEvent.click(toggle);
    expect(dialogs()).toEqual([dialog]);
    expect(dialog?.dataset.state).toBe("open");
    await settle();
    expect(dialogs()).toEqual([dialog]);
    expect(dialog?.open).toBe(true);
  });

  it("no tabbable content: Tab keeps focus on the container", () => {
    const box = document.createElement("div");
    box.tabIndex = -1;
    box.innerHTML = `<p>Text only</p><button disabled>Off</button><span tabindex="-1">x</span>`;
    document.body.append(box);
    box.focus();
    expect(tabbables(box)).toEqual([]);
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    trapTab(e, box);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box);
    box.remove();
  });

  it("[P3-01] focus on a non-stop after the last stop (a focused status line): Tab wraps to the first, Shift+Tab doesn't", () => {
    const box = document.createElement("div");
    box.innerHTML = `<button>First</button><button>Last</button><button disabled>Sent</button><p tabindex="-1">Sent.</p>`;
    document.body.append(box);
    const [first] = tabbables(box);
    const status = box.querySelector("p");
    status?.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    trapTab(tab, box);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    status?.focus();
    const back = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    trapTab(back, box);
    // The browser moves back to "Last" on its own.
    expect(back.defaultPrevented).toBe(false);
    box.remove();
  });

  it("[P3-01] focus on a non-stop before the first stop: Shift+Tab wraps to the last", () => {
    const box = document.createElement("div");
    box.innerHTML = `<h2 tabindex="-1">Title</h2><button>First</button><button>Last</button>`;
    document.body.append(box);
    const last = tabbables(box).at(-1);
    box.querySelector("h2")?.focus();
    const back = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    trapTab(back, box);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    box.remove();
  });

  it("a radio group is one Tab stop; inert and hidden content is skipped", () => {
    const box = document.createElement("div");
    box.innerHTML = `
      <input type="radio" name="g" value="a"><input type="radio" name="g" value="b" checked>
      <div inert><button>Inert</button></div><div hidden><button>Hidden</button></div>
      <a href="#x">Link</a>`;
    document.body.append(box);
    const names = tabbables(box).map((el) => el.getAttribute("value") ?? el.textContent);
    expect(names).toEqual(["b", "Link"]);
    box.remove();
  });
});

/* ---- BottomSheet drag (pure close rule is in sheet-gesture.test.ts) ---- */

const HEIGHT = 400;

function pointer(
  target: Element,
  type: string,
  { y, t, id = 1, primary = true }: { y: number; t: number; id?: number; primary?: boolean },
): void {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y, button: 0 });
  Object.defineProperties(e, {
    pointerId: { value: id },
    isPrimary: { value: primary },
    timeStamp: { value: t },
  });
  act(() => {
    target.dispatchEvent(e);
  });
}

function openSheet(): { grip: HTMLElement; panel: HTMLElement } {
  render(<Harness kind="sheet" />);
  openWith();
  const panel = document.querySelector<HTMLElement>('[data-part="panel"]');
  const grip = document.querySelector<HTMLElement>('[data-part="grip"]');
  if (!panel || !grip) throw new Error("sheet parts missing");
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ height: HEIGHT } as DOMRect);
  grip.setPointerCapture = vi.fn();
  grip.releasePointerCapture = vi.fn();
  grip.hasPointerCapture = vi.fn(() => true);
  return { grip, panel };
}

describe("[P0-09] BottomSheet drag", () => {
  it("has a decorative handle, safe-area padding is in the CSS, the grip owns the drag", () => {
    const { grip } = openSheet();
    expect(grip.querySelector(".overlay-handle")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("follows the finger and springs back from a short slow drag", async () => {
    const { grip, panel } = openSheet();
    pointer(grip, "pointerdown", { y: 100, t: 0 });
    pointer(grip, "pointermove", { y: 140, t: 400 });
    expect(panel.style.transform).toBe("translate3d(0px, 40px, 0px)");
    expect(panel.dataset.dragging).toBe("");
    pointer(grip, "pointerup", { y: 140, t: 800 });
    expect(panel.style.transform).toBe("");
    expect(panel.dataset.dragging).toBeUndefined();
    await settle();
    expect(dialogs()[0]?.dataset.state).toBe("open");
  });

  it("closes after a slow drag past 25% of its height", async () => {
    const { grip } = openSheet();
    pointer(grip, "pointerdown", { y: 100, t: 0 });
    pointer(grip, "pointermove", { y: 150, t: 500 });
    pointer(grip, "pointermove", { y: 201, t: 1000 });
    pointer(grip, "pointerup", { y: 201, t: 1500 });
    expect(dialogs()[0]?.dataset.state).toBe("closing");
    await settle();
    expect(dialogs()).toHaveLength(0);
  });

  it("[P5-14] Esc in the middle of a drag leaves nothing of the drag behind, so the exit plays", () => {
    const { grip, panel } = openSheet();
    const backdrop = document.querySelector<HTMLElement>(".overlay-backdrop");
    pointer(grip, "pointerdown", { y: 100, t: 0 });
    pointer(grip, "pointermove", { y: 140, t: 400 });
    expect(panel.style.transition).toBe("none");
    expect(backdrop?.style.transition).toBe("none");
    key("Escape");
    expect(dialogs()[0]?.dataset.state).toBe("closing");
    expect(panel.getAttribute("style") ?? "").toBe("");
    expect(backdrop?.getAttribute("style") ?? "").toBe("");
    expect(panel.dataset.dragging).toBeUndefined();
  });

  it("closes on a short fast flick", async () => {
    const { grip } = openSheet();
    pointer(grip, "pointerdown", { y: 100, t: 1000 });
    pointer(grip, "pointermove", { y: 130, t: 1040 });
    pointer(grip, "pointerup", { y: 130, t: 1050 });
    await settle();
    expect(dialogs()).toHaveLength(0);
  });

  it("pointercancel springs back, even past the threshold", async () => {
    const { grip, panel } = openSheet();
    pointer(grip, "pointerdown", { y: 0, t: 0 });
    pointer(grip, "pointermove", { y: 300, t: 100 });
    pointer(grip, "pointercancel", { y: 300, t: 120 });
    expect(panel.style.transform).toBe("");
    await settle();
    expect(dialogs()[0]?.dataset.state).toBe("open");
  });

  it("ignores a second finger", () => {
    const { grip, panel } = openSheet();
    pointer(grip, "pointerdown", { y: 100, t: 0, id: 1 });
    pointer(grip, "pointerdown", { y: 300, t: 10, id: 2, primary: false });
    pointer(grip, "pointermove", { y: 380, t: 20, id: 2, primary: false });
    expect(panel.style.transform).toBe("");
    pointer(grip, "pointermove", { y: 110, t: 30, id: 1 });
    expect(panel.style.transform).toBe("translate3d(0px, 10px, 0px)");
  });

  it("an upward drag lifts the sheet only a little", () => {
    const { grip, panel } = openSheet();
    pointer(grip, "pointerdown", { y: 300, t: 0 });
    pointer(grip, "pointermove", { y: 0, t: 100 });
    expect(panel.style.transform).toBe("translate3d(0px, -24px, 0px)");
  });

  it("a press on the close button is a tap, not a drag", () => {
    const { panel } = openSheet();
    const close = screen.getByRole("button", { name: "Close" });
    pointer(close, "pointerdown", { y: 0, t: 0 });
    pointer(close, "pointermove", { y: 200, t: 50 });
    expect(panel.style.transform).toBe("");
  });
});

// An overlay opened from an async callback (MemberScanner: `setFound` after the verify) commits its layout effects
// (`showModal()`) in one task and its passive effects in a later one. An Escape in between (a loaded page) reached a
// dialog with no listeners: the browser closed it natively and `onClose` never ran (P2-02 gate, KI-99). A sibling
// rendered after the overlay fires the event from its own layout effect, i.e. after the overlay's layout effects and
// before its passive effects.
describe.each(Object.keys(KINDS) as Kind[])(
  "[P2-02] %s overlay closes from the first commit",
  (kind) => {
    function FireOnOpen({ event }: { event: "cancel" | "close" }) {
      useLayoutEffect(() => {
        const dialog = document.querySelector("dialog");
        if (!dialog?.open) return;
        if (event === "close") dialog.close();
        else dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      });
      return null;
    }
    function Opener({ event, onClose }: { event: "cancel" | "close"; onClose: () => void }) {
      const [open, setOpen] = useState(false);
      const Overlay = KINDS[kind];
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open
          </button>
          <Overlay
            open={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            title="Award gold"
          >
            <button type="button">Award</button>
          </Overlay>
          {open && <FireOnOpen event={event} />}
        </>
      );
    }

    it.each(["cancel", "close"] as const)(
      "a native %s right after showModal() still tells the parent",
      async (event) => {
        const onClose = vi.fn();
        render(<Opener event={event} onClose={onClose} />);
        openWith();
        await settle();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(dialogs()).toHaveLength(0);
      },
    );
  },
);

describe("[P5-09] with the app's watchers", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = watchA11y();
  });
  afterEach(() => {
    stop();
  });

  it("[P5-09] a parent that unmounts it on close: focus still goes back to the trigger", async () => {
    function Page(): React.JSX.Element {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open
          </button>
          {open ? (
            <Modal
              open
              onClose={() => {
                setOpen(false);
              }}
              title="Record a renewal"
            />
          ) : null}
        </>
      );
    }
    render(<Page />);
    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    fireEvent.click(trigger);
    key("Escape");
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });
  it("[P5-09] a trigger that goes while open (an approved request leaves the list): focus lands on what is left around it", async () => {
    function Queue(): React.JSX.Element {
      const [open, setOpen] = useState(false);
      const [done, setDone] = useState(false);
      return (
        <main>
          <ul data-testid="queue">
            {done ? null : (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(true);
                  }}
                >
                  Open
                </button>
              </li>
            )}
          </ul>
          <Modal
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            title="Approve"
          >
            <button
              type="button"
              onClick={() => {
                setDone(true);
              }}
            >
              Confirm
            </button>
          </Modal>
        </main>
      );
    }
    render(<Queue />);
    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    key("Escape");
    await settle();
    expect(document.activeElement).toBe(screen.getByTestId("queue"));
  });
  it("takes the overlay's history entry off first, then follows the link once", async () => {
    const onLink = vi.fn((e: React.MouseEvent) => {
      e.preventDefault();
    });
    render(
      <BottomSheet open onClose={() => undefined} title="More" historyBack>
        <a href="/another-page" onClick={onLink}>
          Offers
        </a>
        <a href="tel:02079460000" onClick={onLink}>
          Call
        </a>
      </BottomSheet>,
    );
    const token = (): unknown => (history.state as Record<string, unknown> | null)?.mozSheet;
    expect(token()).toBeTypeOf("string");
    const link = screen.getByRole("link", { name: "Offers", hidden: true });
    fireEvent.click(link);
    fireEvent.click(link);
    expect(onLink).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onLink).toHaveBeenCalledTimes(1);
    });
    expect(token()).toBeUndefined();
  });

  it("leaves other links alone: a phone number, a new tab", () => {
    const onLink = vi.fn((e: React.MouseEvent) => {
      e.preventDefault();
    });
    render(
      <BottomSheet open onClose={() => undefined} title="Shop" historyBack>
        <a href="tel:02079460000" onClick={onLink}>
          Call
        </a>
        <a href="/help" target="_blank" onClick={onLink}>
          Help
        </a>
      </BottomSheet>,
    );
    for (const name of ["Call", "Help"])
      fireEvent.click(screen.getByRole("link", { name, hidden: true }));
    expect(onLink).toHaveBeenCalledTimes(2);
  });

  it("an overlay nothing on this page opened closes to the page's heading, not to the top of the document", async () => {
    const page = (open: boolean): React.JSX.Element => (
      <main>
        <h1>Brew & Bloom</h1>
        <Modal open={open} onClose={() => undefined} title="How was your visit?">
          <button type="button">5 stars</button>
        </Modal>
      </main>
    );
    const { rerender } = render(page(true));
    rerender(page(false));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    });
  });
});

describe("[P5-14] W8: an overlay that opened over another one's panel", () => {
  /** Opened by itself (a reload with a kept draft) while the outer panel had focus. */
  function Over({ fallback }: { fallback?: () => HTMLElement | null }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <BottomSheet open onClose={() => {}} title="Outer">
          <p id="next" tabIndex={-1}>
            Next
          </p>
          <button type="button" id="off" disabled>
            Off
          </button>
        </BottomSheet>
        <BottomSheet
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          title="Inner"
          {...(fallback ? { fallbackFocus: fallback } : {})}
        >
          <button type="button">Done</button>
        </BottomSheet>
      </>
    );
  }
  const outerPanel = () =>
    screen.getByRole("dialog", { name: "Outer" }).querySelector('[data-part="panel"]');
  const closeInner = async (ui: React.JSX.Element) => {
    render(ui);
    // As browsers do: closing a modal dialog gives focus back to what had it before.
    const close = vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.removeAttribute("open");
      outerPanel()?.querySelector<HTMLElement>("button")?.blur();
      (outerPanel() as HTMLElement).focus();
    });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Inner" }), { key: "Escape" });
    await settle();
    close.mockRestore();
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
  };

  it("[P5-14] W8: with `fallbackFocus`, that one gets focus, not the bare panel", async () => {
    await closeInner(<Over fallback={() => document.getElementById("next")} />);
    expect(document.activeElement).toBe(document.getElementById("next"));
  });

  it("[P5-14] W8: without `fallbackFocus`, focus goes back to the panel as before", async () => {
    await closeInner(<Over />);
    expect(document.activeElement).toBe(outerPanel());
  });

  it.each([
    ["is missing", () => null],
    ["can't take focus", () => document.getElementById("off")],
  ])("[P5-14] W8: a fallback that %s: focus goes back to the panel", async (_name, fallback) => {
    await closeInner(<Over fallback={fallback} />);
    expect(document.activeElement).toBe(outerPanel());
  });
});
