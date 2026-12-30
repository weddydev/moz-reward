"use client";

import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { cx } from "@/lib/cx";
import { anim, reducedMotionNow } from "@/lib/motion/anim";
import { springEasing, TABS } from "@/lib/motion/controls";
import { overflowSides, revealScrollLeft } from "@/lib/overflow-sides";
import { useHydrated } from "@/lib/use-hydrated";

export type TabItem<T extends string> = { value: T; label: string; count?: number };

/** The edge fade's width (the `40px` in the mask classes below). */
const TAB_FADE_PX = 40;

// Layout effects only run in the browser; the server render places the pill with CSS alone.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The element's running animations ([] where Web Animations are missing, e.g. jsdom). */
const animationsOf = (el: Element | null | undefined): Animation[] =>
  el && typeof el.getAnimations === "function" ? el.getAnimations() : [];

/**
 * Tabs (PD-06; DESIGN §6.3, §7.4; reference `.seg` + "tabs"): WAI-ARIA tabs on an obsidian track. A metal pill
 * springs to the chosen tab (.6 s) with a light trail behind it (.95 s); the panel slides in 32 px from the side
 * you moved toward (380 ms). Numbers in a panel count up with `CountUp`. Arrows move focus and selection
 * (wrapping), Home and End jump; activation is automatic. The pill sits by CSS alone (`--n` tabs, `--i` chosen),
 * so the server render is right and rapid switching retargets the transitions instead of queueing; a new switch
 * mid-slide restarts the slide. Columns are equal: the track fills its row, and when the labels don't fit it
 * grows to the widest label × n and scrolls inside its own row, keeping the chosen tab in view. Reduced motion:
 * the pill and panel move at once. Disabled until hydrated so an early press is never lost (C-20).
 * `parity` marks the track for the parity harness.
 */
export function Tabs<T extends string>({
  label,
  items,
  value,
  onChange,
  children,
  className,
  parity,
}: {
  label: string;
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (value: T) => void;
  children: ReactNode;
  className?: string;
  parity?: string;
}): React.JSX.Element {
  const base = useId();
  const hydrated = useHydrated();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panels = useRef<HTMLDivElement>(null);
  const index = Math.max(
    0,
    items.findIndex((t) => t.value === value),
  );
  const shown = useRef(index);

  // A row of tabs wider than the screen fades at the side that has more (P2-A close design review): set on the
  // element (data-overflow), not in state, so scrolling never re-renders the tabs.
  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const measure = (): void => {
      sc.dataset["overflow"] = overflowSides(sc.scrollLeft, sc.scrollWidth, sc.clientWidth);
    };
    measure();
    sc.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(sc);
    // The row itself too: a count arriving widens a tab without resizing the scroller.
    if (sc.firstElementChild) observer?.observe(sc.firstElementChild);
    return () => {
      sc.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [items.length]);

  // The motion follows the value, not the click: a parent that refuses a change gets none.
  useBrowserLayoutEffect(() => {
    const from = shown.current;
    shown.current = index;
    if (from === index) return;
    const dir = index > from ? 1 : -1;
    // The pill and its trail glide from wherever they are now (mid-glide included) to the chosen tab; CSS
    // already holds them at the new place, so a cancelled or skipped glide still ends right.
    const seg = scroller.current?.querySelector(".m-seg");
    if (!reducedMotionNow())
      for (const [sel, ms] of [
        [".m-seg-ind", TABS.pillMs],
        [".m-seg-trail", TABS.trailMs],
      ] as const) {
        const el = seg?.querySelector<HTMLElement>(sel);
        if (!el || typeof el.animate !== "function") continue;
        const moving = animationsOf(el);
        const at =
          moving.length > 0 ? getComputedStyle(el).transform : `translateX(${String(from * 100)}%)`;
        for (const a of moving) a.cancel();
        const glide = el.animate(
          [{ transform: at }, { transform: `translateX(${String(index * 100)}%)` }],
          { duration: ms, easing: springEasing() },
        );
        // A safety net, as for the wipe: WebKit can leave an animation's clock unstarted (a retargeted transition
        // stuck at its start, CI 45467487343, reproduced on Linux WebKit); a timer still runs, so the pill lands
        // on the chosen tab once its time is up.
        window.setTimeout(() => {
          if (glide.playState === "running") glide.finish();
        }, ms + 120);
      }
    for (const a of animationsOf(panel.current)) a.cancel();
    // Reduced motion: a fade only, no slide (DESIGN §7.2).
    const reduced = reducedMotionNow();
    const slide = anim(
      panel.current,
      reduced
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [
            { opacity: 0, transform: `translateX(${String(dir * TABS.panelShiftPx)}px)` },
            { opacity: 1, transform: "none" },
          ],
      { duration: TABS.panelMs, fill: "none" },
    );
    // The column clips sideways only while the panel slides (`.m-panels[data-sliding]`), so at rest its cards'
    // lift shadows are whole (P4-10). A slide cut short by the next switch leaves it on for the new one; every
    // panel animation (the reduced-motion fade too) takes it off at its end, so a switch made after reduced motion
    // came on mid-slide doesn't leave it on. WebKit can stall an animation's clock (the glide's net above): the
    // same net finishes a stalled slide on time, which also keeps the panel from staying at its first keyframe.
    const column = panels.current;
    if (slide && column) {
      if (!reduced) column.dataset["sliding"] = "";
      const settle = (): void => {
        if (!animationsOf(panel.current).some((a) => a.playState === "running"))
          delete column.dataset["sliding"];
      };
      slide.addEventListener("finish", settle);
      slide.addEventListener("cancel", settle);
      window.setTimeout(() => {
        if (slide.playState === "running") slide.finish();
        settle();
      }, TABS.panelMs + 120);
    }
    // Many tabs: bring the chosen one into the row's view (horizontally only; the page never scrolls).
    const sc = scroller.current;
    const tab = refs.current[index];
    if (!sc || !tab || sc.scrollWidth <= sc.clientWidth) return;
    // In the scroller's own coordinates: `offsetLeft` counts from the track (`.m-seg`, positioned), not from the
    // scroller, so it missed the scroller's 6 px padding and the track's border, and the last tab stayed cut off
    // where the browser's focus scroll didn't already reveal it (WebKit, CI 45061015313).
    const box = sc.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    const left = r.left - box.left + sc.scrollLeft;
    const right = r.right - box.left + sc.scrollLeft;
    // Keep the tab 40 px clear of the edge fade (the mask below) whenever the row shows one (design review D2).
    // Measured now, not read from data-overflow: on mount this layout effect runs before that attribute is set.
    const fade =
      overflowSides(sc.scrollLeft, sc.scrollWidth, sc.clientWidth) === "none" ? 0 : TAB_FADE_PX;
    const next = revealScrollLeft({
      scrollLeft: sc.scrollLeft,
      clientWidth: sc.clientWidth,
      left,
      right,
      fade,
    });
    if (Math.abs(next - sc.scrollLeft) >= 1) sc.scrollLeft = next;
  }, [index]);

  function onKeyDown(e: React.KeyboardEvent) {
    const last = items.length - 1;
    const next =
      e.key === "ArrowRight"
        ? (index + 1) % items.length
        : e.key === "ArrowLeft"
          ? (index - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const target = items[next];
    if (!target) return;
    onChange(target.value);
    refs.current[next]?.focus();
  }

  return (
    <div className={cx("m-tabs", className)}>
      <div
        ref={scroller}
        className={cx(
          "m-seg-scroll",
          "data-[overflow=end]:[mask-image:linear-gradient(to_right,black_calc(100%-40px),transparent)]",
          "data-[overflow=start]:[mask-image:linear-gradient(to_left,black_calc(100%-40px),transparent)]",
          "data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent,black_40px,black_calc(100%-40px),transparent)]",
        )}
      >
        <div
          role="tablist"
          aria-label={label}
          onKeyDown={onKeyDown}
          data-parity={parity}
          // The page can hydrate before this row does. Until then every tab is disabled, so a row that scrolls has
          // nothing to focus (axe `scrollable-region-focusable`, KI-20): tests wait for no [data-hydrating].
          data-hydrating={hydrated ? undefined : ""}
          className="m-seg"
          style={{ "--n": items.length, "--i": index } as React.CSSProperties}
        >
          <span aria-hidden="true" className="m-seg-trail" />
          <span aria-hidden="true" className="m-seg-ind" />
          {items.map((t, i) => {
            const selected = t.value === value;
            return (
              <button
                key={t.value}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                id={`${base}-tab-${String(i)}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${base}-panel`}
                // The chosen tab holds the tab stop; with none chosen, the first does (FOLLOWUPS 82).
                tabIndex={i === index ? 0 : -1}
                // Disabled until hydrated so an early press is never lost (C-20).
                disabled={!hydrated}
                onClick={() => {
                  if (!selected) onChange(t.value);
                }}
              >
                {t.label}
                {t.count !== undefined ? (
                  <>
                    {" "}
                    <span className="m-seg-count">{t.count}</span>
                  </>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={panels} className="m-panels">
        <div
          ref={panel}
          id={`${base}-panel`}
          role="tabpanel"
          aria-labelledby={`${base}-tab-${String(index)}`}
          tabIndex={0}
          className="m-tabpanel"
        >
          {children}
        </div>
      </div>
    </div>
  );
}
