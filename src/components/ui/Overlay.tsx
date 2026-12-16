"use client";

import { X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { FxCanvas } from "@/components/motion/FxCanvas";
import { cx } from "@/lib/cx";
import { around, focusNewPage, land } from "@/lib/keep-focus";
import { useHydrated } from "@/lib/use-hydrated";
import { trapTab } from "./focus-trap";
import { IconButton } from "./IconButton";
import { currentTrigger, trackTriggers } from "./overlay-trigger";
import { lockScroll } from "./scroll-lock";
import { leaveSheets, sheetHistory } from "./sheet-history";
import { useSheetDrag } from "./use-sheet-drag";

export type OverlayKind = "modal" | "panel" | "sheet";

export type OverlayProps = {
  /** Controlled: the overlay shows while true and plays its exit when it turns false. */
  open: boolean;
  /** Close button, Esc, backdrop tap and (BottomSheet) a drag ask to close through this. */
  onClose: () => void;
  /** Visible heading and the dialog's accessible name. */
  title: string;
  /** Short text under the title; becomes the dialog's description. */
  description?: ReactNode;
  children?: ReactNode;
  /** Actions pinned under the scrolling content. */
  footer?: ReactNode;
  /** Focused on open. Default: the dialog itself, so a screen reader reads its name first and Tab starts at the top. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Where focus goes on close when there is no trigger to return to (an overlay that opened by itself, like a
   * celebration) and the browser left it on `<body>`. Made focusable (`tabindex="-1"`) if it isn't.
   */
  fallbackFocus?: () => HTMLElement | null;
  /**
   * Open in the next animation frame instead of inside the commit that mounts the overlay (C-130). `showModal()`
   * restyles the whole document (the page behind turns inert: as costly as a custom property set on `<html>`),
   * so an overlay that mounts a large tree by itself (a celebration) carried both in one long task. A frame
   * later is never seen (the enter transition starts from the open); focus, Esc and the scroll lock follow it.
   */
  openOnFrame?: boolean;
  /**
   * Called once per open, right after `showModal()` put the dialog on screen (with `openOnFrame`, in that frame).
   * A timeline that must start with what is seen starts here, not at the mount: a frame-starved browser can hold
   * the opening frame back for a second or more (KI-10).
   */
  onOpened?: () => void;
  /**
   * Back closes it (P4-04 plan §9): while open it has a history entry of its own on the same address
   * (`sheet-history.ts`). A link inside it takes that entry off by itself; a flow that navigates from inside the open
   * overlay by script calls `leaveSheets()` first.
   */
  historyBack?: boolean;
  className?: string;
};

type Phase = "closed" | "open" | "closing";

/** A plain click on a link that takes this tab to another page of the app (not a new tab, a download or `tel:`). */
function samePageTab(e: React.MouseEvent, link: HTMLAnchorElement): boolean {
  return (
    e.button === 0 &&
    !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
    (link.target === "" || link.target === "_self") &&
    !link.hasAttribute("download") &&
    link.origin === location.origin
  );
}

/** Focus is nowhere useful after a close: on `<body>`, or still inside the dialog that is leaving. */
function lostFocus(dialog: HTMLDialogElement | null): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !!dialog?.contains(active);
}
/** A backdrop press this soon after opening is the tail of a double-click on the trigger, not a dismissal. */
const BACKDROP_GUARD_MS = 300;
/** How late a busy page may deliver a double-click's second click (`detail > 1`) and still count as its tail. */
const TAIL_DETAIL_MS = 1000;
/**
 * How long past its exit transitions' own end a close waits for them to report `finished` before it closes anyway
 * (KI-10): a browser that draws no frame (Linux WebKit under load, CI 47515456720) never finishes a transition, and
 * a dialog left in "closing" blocks the page. The exits are 160–220 ms, so this never cuts a drawn one short.
 */
const EXIT_GUARD_MS = 750;

/**
 * The one overlay engine behind Modal, SidePanel and BottomSheet (P0-09 AC 2, 3, 11). A modal `<dialog>` in a
 * portal: the browser puts it in the top layer and makes the page behind inert to pointer and assistive tech.
 * On top of that: Tab/Shift+Tab cycle inside it; Esc closes the top overlay only (each dialog listens on itself,
 * and portals keep stacked dialogs out of each other's DOM); focus returns to the trigger, or stays on the page
 * when the trigger is gone; the page scroll is locked by a shared counter. Enter uses `@starting-style`, exit is
 * a state the CSS transitions to; the dialog closes once those transitions finish (interruptible: reopening
 * mid-exit reverses them). Motion: transform + opacity, ≤ 300ms, fade only under reduced motion (globals.css).
 */
export function Overlay({
  kind,
  open,
  onClose,
  title,
  description,
  children,
  footer,
  initialFocus,
  fallbackFocus,
  openOnFrame = false,
  onOpened,
  historyBack = false,
  className,
}: OverlayProps & { kind: OverlayKind }): React.JSX.Element | null {
  const [phase, setPhase] = useState<Phase>(open ? "open" : "closed");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const gripRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  /** What was around the trigger when it opened this: where focus goes if the trigger is gone by the close. */
  const triggerPlaces = useRef<HTMLElement[]>([]);
  const releaseScroll = useRef<(() => void) | null>(null);
  const onCloseRef = useRef(onClose);
  const fallbackRef = useRef(fallbackFocus);
  const initialFocusRef = useRef(initialFocus);
  const onOpenedRef = useRef(onOpened);
  /** The phase as last committed, read by the unmount cleanup (which sees no fresh state). */
  const phaseRef = useRef<Phase>(phase);
  const openedAt = useRef(0);
  const hydrated = useHydrated();
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
    fallbackRef.current = fallbackFocus;
    initialFocusRef.current = initialFocus;
    onOpenedRef.current = onOpened;
    phaseRef.current = phase;
  });
  useEffect(trackTriggers, []);
  const requestClose = useCallback(() => {
    onCloseRef.current();
  }, []);

  // Follow the controlled prop (reopening mid-exit goes straight back to "open").
  if (open && phase !== "open") setPhase("open");
  else if (!open && phase === "open") setPhase("closing");

  /** Focus back to the trigger; with none, to `fallbackFocus` if focus was left nowhere useful. Runs once per open. */
  const restoreFocus = useCallback((dialog: HTMLDialogElement | null) => {
    const target = returnFocus.current;
    returnFocus.current = null;
    // Trigger removed while open (an approved request left the list): the fallback the overlay names (P1-D close QA
    // MINOR 7), else what is left around the trigger; with none on this page (it opened by itself, or by a link on the
    // page before: `?rate=1`), the page's heading (P5-09).
    if (target?.isConnected) target.focus({ preventScroll: true });
    else if (lostFocus(dialog)) {
      const fallback = fallbackRef.current?.();
      if (fallback?.isConnected) {
        if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
        fallback.focus({ preventScroll: true });
      } else if (!land(triggerPlaces.current)) {
        (document.activeElement as HTMLElement | null)?.blur();
        focusNewPage(document.body);
      }
    }
  }, []);

  const finish = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    releaseScroll.current?.();
    releaseScroll.current = null;
    restoreFocus(dialog);
    setPhase("closed");
  }, [restoreFocus]);

  // Back closes it: an entry of its own while open, taken off again when it closes any other way (P4-04 plan §9).
  // Pushed in the layout phase, before the open effect below shows the dialog: a sheet committed outside a click (a
  // lazy chunk's Suspense retry) runs passive effects a task later, and a Back in that gap left the page (KI-243).
  // Taken off in a passive cleanup, after a navigation that unmounts the sheet has written its own entry.
  const backable = historyBack && phase === "open" && hydrated;
  const historyToken = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (backable && historyToken.current === null) {
      historyToken.current = sheetHistory().open(requestClose);
    }
  }, [backable, requestClose]);
  useEffect(() => {
    if (!backable) return;
    return () => {
      const token = historyToken.current;
      historyToken.current = null;
      if (token !== null) sheetHistory().close(token);
    };
  }, [backable]);

  // A link followed from inside: the entry comes off first, then the same click goes on, so Back from the new page
  // lands on this one and not on an entry for a sheet that is gone (P5-09). Taps while it comes off are dropped.
  const leaving = useRef(false);
  const onLinkClick = (e: React.MouseEvent): void => {
    if (historyToken.current === null || (sheetHistory().size === 0 && !leaving.current)) return;
    const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || !samePageTab(e, link)) return;
    e.preventDefault();
    e.stopPropagation();
    if (leaving.current) return;
    leaving.current = true;
    void leaveSheets().then(() => {
      leaving.current = false;
      link.click();
    });
  };

  // Open: into the top layer, lock the page, move focus in (with `openOnFrame`, in the next frame).
  useLayoutEffect(() => {
    if (phase !== "open") return;
    const dialog = dialogRef.current;
    const panel = panelRef.current;
    if (!dialog || !panel) return;
    const openNow = (): void => {
      let opened = false;
      if (!dialog.open) {
        // Remember the trigger before showModal() moves focus.
        returnFocus.current = currentTrigger();
        triggerPlaces.current = returnFocus.current ? around(returnFocus.current) : [];
        dialog.showModal();
        openedAt.current = performance.now();
        opened = true;
      }
      releaseScroll.current ??= lockScroll();
      panel.style.transform = "";
      delete panel.dataset.keepTransform;
      const target = initialFocus?.current ?? panel;
      // showModal() itself focuses the first focusable area (Chromium: the panel, tabindex -1), so an explicit
      // `initialFocus` takes over right after opening (KI-142); later runs leave focus the user moved alone.
      if (
        (opened && initialFocus?.current) ||
        !dialog.contains(document.activeElement) ||
        document.activeElement === dialog
      ) {
        target.focus({ preventScroll: true });
      }
      if (opened) onOpenedRef.current?.();
    };
    if (!openOnFrame || dialog.open) {
      openNow();
      return;
    }
    const frame = requestAnimationFrame(openNow);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [phase, hydrated, initialFocus, openOnFrame]);

  // Close: let the exit transitions finish (a drag hands over its current position), then leave the top layer;
  // a guard timer closes it anyway when no frame comes to finish them (EXIT_GUARD_MS).
  useLayoutEffect(() => {
    if (phase !== "closing") return;
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel && panel.dataset.keepTransform === undefined) panel.style.transform = "";
    if (backdrop) backdrop.style.opacity = "";
    let cancelled = false;
    const animations = [panel, backdrop].flatMap((el) =>
      el && typeof el.getAnimations === "function" ? el.getAnimations() : [],
    );
    const exitEnd = Math.max(
      0,
      ...animations.map((a) => {
        const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
        return Number.isFinite(end) ? end : 0;
      }),
    );
    const done = (): void => {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(guard);
      finish();
    };
    const guard = setTimeout(done, exitEnd + EXIT_GUARD_MS);
    void Promise.allSettled(animations.map((a) => a.finished)).then(done);
    return () => {
      cancelled = true;
      clearTimeout(guard);
    };
  }, [phase, finish]);

  // A body that scrolls must be reachable by keyboard (axe scrollable-region-focusable); one that fits is not a stop.
  // While more of it sits below the fold, `data-overflow` fades its bottom edge as a scroll cue (P1-A DES-M2); once
  // scrolled, `data-scrolled` fades its top edge too, under the pinned heading (P5-09).
  useEffect(() => {
    const body = bodyRef.current;
    if (phase !== "open" || !body || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (body.scrollHeight > body.clientHeight + 1) body.tabIndex = 0;
      else body.removeAttribute("tabindex");
      body.toggleAttribute(
        "data-overflow",
        body.scrollTop + body.clientHeight < body.scrollHeight - 1,
      );
      body.toggleAttribute("data-scrolled", body.scrollTop > 1);
    };
    const observer = new ResizeObserver(update);
    observer.observe(body);
    for (const child of body.children) observer.observe(child);
    body.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", update);
    };
  }, [phase, hydrated]);

  // Unmounted while open (route change): give the page back. Unmounted while closing (the parent's own exit timer
  // beat the transition's `finished`, e.g. on a loaded phone): `finish` never ran, so put focus back here, or it is
  // left on <body> (CI 45962514589). Unmounted while open by its parent's own `{open && …}`, the trigger still there:
  // focus goes back to it too (P5-09); no fallback then, as a route change's new page places focus itself.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      releaseScroll.current?.();
      releaseScroll.current = null;
      if (phaseRef.current === "closing") restoreFocus(dialog);
      else if (returnFocus.current?.isConnected && lostFocus(dialog)) restoreFocus(dialog);
    };
  }, [restoreFocus]);

  // Keyboard and native close paths, on the dialog itself (never the document), so only the top one reacts. A layout
  // effect, like `showModal()` above: opened from an async callback, passive effects run a task later, and an Esc in
  // that gap closed the dialog natively with nobody listening, so `onClose` never ran (P2-02 gate, KI-99).
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const panel = panelRef.current;
    if (phase === "closed" || !dialog || !panel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (dialog.dataset.state === "open") requestClose();
        return;
      }
      trapTab(e, panel);
    };
    // Esc that reached the browser's own dialog handling (e.g. a close request from assistive tech).
    const onCancel = (e: Event) => {
      e.preventDefault();
      if (dialog.dataset.state === "open") requestClose();
    };
    // The browser closed it without us (a forced close request): tidy up and tell the parent.
    const onNativeClose = () => {
      if (dialog.dataset.state === "open") requestClose();
      finish();
    };
    // The tail of a double tap on the trigger lands on the backdrop or the panel that has just appeared under the
    // finger, and the browser moves focus there (P2-B close QA minor 4: off the step-up code field). Put it back where
    // the open placed it; a press on a control, or any press once the overlay has been up a moment, is left alone.
    const onClick = (e: MouseEvent) => {
      const since = performance.now() - openedAt.current;
      const tail = since < BACKDROP_GUARD_MS || (e.detail > 1 && since < TAIL_DETAIL_MS);
      if (!tail || dialog.dataset.state !== "open") return;
      const active = document.activeElement;
      const offControl =
        !active ||
        active === document.body ||
        active === dialog ||
        active === panel ||
        !dialog.contains(active);
      if (offControl) (initialFocusRef.current?.current ?? panel).focus({ preventScroll: true });
    };
    dialog.addEventListener("keydown", onKeyDown);
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("click", onClick);
      dialog.removeEventListener("keydown", onKeyDown);
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
    };
  }, [phase, hydrated, requestClose, finish]);

  useSheetDrag(
    kind === "sheet" && phase === "open" && hydrated,
    { panel: panelRef, backdrop: backdropRef, grip: gripRef, body: bodyRef },
    requestClose,
  );

  if (phase === "closed" || !hydrated) return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      className="overlay"
      data-kind={kind}
      data-state={phase}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
    >
      <div
        ref={backdropRef}
        className="overlay-backdrop"
        aria-hidden="true"
        onClick={(e) => {
          // The second click of a double-click on the trigger lands here, on the backdrop that has just
          // appeared under the pointer: only a single press made once the overlay has been up a moment
          // closes it. `detail > 1` catches a double-click a busy page delivers late; the time guard
          // catches a quick double tap, which can report `detail` 1.
          if (e.detail > 1) return;
          if (performance.now() - openedAt.current >= BACKDROP_GUARD_MS) requestClose();
        }}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        data-part="panel"
        onClickCapture={onLinkClick}
        className={cx("overlay-panel bg-surface text-ink", className)}
      >
        <div ref={gripRef} data-part="grip" className="overlay-grip">
          {kind === "sheet" && (
            <div className="overlay-handle" aria-hidden="true">
              <span className="bg-line rounded-pill block h-1 w-9" />
            </div>
          )}
          <div className="flex items-start gap-3 px-5 pt-4 pb-1.5 sm:px-6">
            <div className="min-w-0 flex-1 pt-2">
              <h2 id={titleId} className="text-h3 [overflow-wrap:anywhere]">
                {title}
              </h2>
              {description && (
                <p
                  id={descriptionId}
                  className="text-small text-ink-2 mt-1 [overflow-wrap:anywhere]"
                >
                  {description}
                </p>
              )}
            </div>
            <IconButton icon={X} label="Close" onClick={requestClose} className="-mr-2" />
          </div>
        </div>
        <div
          ref={bodyRef}
          data-part="body"
          role="region"
          aria-labelledby={titleId}
          className="overlay-body px-5 pb-5 sm:px-6"
        >
          {children}
        </div>
        {footer && (
          <div
            data-part="footer"
            className="border-line flex flex-wrap justify-end gap-3 border-t px-5 py-4 sm:px-6"
          >
            {footer}
          </div>
        )}
      </div>
      {/* Sparks and coins from a press in here draw above the dialog: the root canvas sits under the top layer. */}
      <FxCanvas />
    </dialog>,
    document.body,
  );
}
