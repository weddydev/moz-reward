import { anim, reducedMotionNow } from "./anim";
import { burst } from "./fx";
import {
  circleClip,
  clearWipe,
  type Point,
  remainingDelay,
  riseDelay,
  setWipe,
  setWipeBack,
  takeWipe,
  takeWipeBack,
  WIPE,
  wipePoint,
  wipeRadius,
} from "./wipe";
import { setWipePlayer } from "./wipe-player";

/**
 * The app's card → shop gold wipe (PD-08, DESIGN §7.3), the reference's phone script spread over a real
 * navigation. The tap starts it (`startWipe`): the metal circle grows over the content area from the tap on a
 * fixed stage (`WipeStage`, outside the page content, under the dock and rail), sparks fly at 80 ms and the
 * Wallet sinks. The shop page's content takes it when it commits (`openWipe`, from `RouteContent`): instead of
 * sliding it opens in the same circle 110 ms after the tap (later if the network was slower: the metal simply
 * holds), its `[data-rise]` parts rise and a `[data-wipe-bar]` fills. A commit before the metal covers the screen
 * (a fast phone commits the loading cover within a frame or two) leaves a copy of the Wallet on the stage under the
 * metal, still sinking, so the Wallet never simply vanishes (`walletCopyAt`). Back (`wipeBack`) closes a copy of the
 * shop onto the back button while the Wallet returns (`returnWipe`). Reduced motion: none of this; the normal
 * 150 ms fade runs. Nobody takes the wipe within `WIPE.ttlMs` (navigation failed or went elsewhere): the stage
 * fades away and the Wallet comes back.
 */

let stage: HTMLElement | null = null;
let sinking: Animation | null = null;
/** The Wallet as it was at the tap, for `openWipe` to sink under the metal if the shop commits early. */
let walletCopy: HTMLElement | null = null;
let abandonTimer: ReturnType<typeof setTimeout> | undefined;
/** The 80 ms sparks; an abandoned wipe (dock tap, back) cancels them so they never burst over the new page. */
let sparksTimer: ReturnType<typeof setTimeout> | undefined;

export function registerWipeStage(el: HTMLElement | null): void {
  stage = el;
  setWipePlayer({ liftCover, openWipe, returnWipe, settleWipe, startWipe, wipeBack });
}

/** A plain left click (a modified one opens a new tab and plays nothing). */
export function isPlainClick(e: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}): boolean {
  return (
    e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented
  );
}

/** The stage covers the content area: below the header while it is on screen, right of the rail. */
export function stageBox(main: { top: number; left: number }): { top: number; left: number } {
  return { top: Math.max(0, Math.round(main.top)), left: Math.max(0, Math.round(main.left)) };
}

/** The content sinks about the viewport's upper third (the reference's `50% 30%` of the phone screen). */
export function sinkOrigin(
  content: { left: number; top: number },
  viewport: { width: number; height: number },
): string {
  const x = viewport.width / 2 - content.left;
  const y = viewport.height * 0.3 - content.top;
  return `${String(Math.round(x))}px ${String(Math.round(y))}px`;
}

/**
 * Where the Wallet's copy picks up its sink when the shop commits `elapsed` ms after the tap (PD-11): the sink's
 * own time (600 ms, held at its end after), or null once the metal (620 ms) covers the screen and nothing of the
 * Wallet could show.
 */
export function walletCopyAt(elapsed: number): number | null {
  if (!Number.isFinite(elapsed) || elapsed >= WIPE.durationMs) return null;
  return Math.min(Math.max(0, elapsed), WIPE.walletMs);
}

/**
 * How far down a copy reaches, in screen heights. More than 1: the Wallet's copy sinks to .92 about a point 30% down,
 * which pulls in what is up to 0.3 + 0.7 / .92 = 1.061 screens down, and a `[data-rise]` part caught mid-rise measures
 * up to `WIPE.rise.fromPx` lower than where the copy shows it.
 */
const COPY_REACH = 1.1;

/** Takes out of a copy what may be in the page only once, or would play again: ids, test ids and wipe parts. */
function bare(copy: HTMLElement): void {
  for (const n of [copy, ...copy.querySelectorAll("*")]) {
    n.removeAttribute("id");
    n.removeAttribute("data-testid");
    n.removeAttribute("data-rise");
    n.removeAttribute("data-wipe-bar");
  }
}

/**
 * A stage copy of the page content (`wipeBack`'s shop, `startWipe`'s Wallet): no ids, test ids or wipe parts,
 * inert and hidden from assistive tech, placed over the content's box on the stage.
 */
function stageCopy(
  content: HTMLElement,
  rect: DOMRect,
  box: { top: number; left: number },
): HTMLElement {
  const copy = content.cloneNode(true) as HTMLElement;
  dropBelow(content, copy, window.innerHeight * COPY_REACH);
  copy.removeAttribute("data-route-content");
  bare(copy);
  copy.setAttribute("data-wipe-clone", "");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  Object.assign(copy.style, {
    position: "absolute",
    left: `${String(rect.left - box.left)}px`,
    top: `${String(rect.top - box.top)}px`,
    width: `${String(rect.width)}px`,
    margin: "0",
    // The page may be a hidden one (`wipeBack`): its copy never is.
    opacity: "",
  });
  return copy;
}

/**
 * Takes out of a page copy what starts below `bottom` (KI-378): styling and laying out a long page a second time
 * costs a phone a long task, and the wipe never shows that part (`COPY_REACH`). Only trailing children go, so nothing
 * above them moves, and their container keeps its height (a card's ground still runs off the screen). A grid would
 * share that spare height out among its rows, so its rows are packed at the top; nothing else gets `align-content`,
 * which would turn off margin collapsing in a block.
 */
function dropBelow(original: Element, copy: Element, bottom: number): void {
  let i = original.children.length - 1;
  for (; i >= 0; i--) {
    const child = original.children[i];
    if (!child || child.getBoundingClientRect().top < bottom) break;
    copy.children[i]?.remove();
  }
  if (
    i < original.children.length - 1 &&
    copy instanceof HTMLElement &&
    original instanceof HTMLElement
  ) {
    copy.style.minHeight = `${String(original.offsetHeight)}px`;
    if (getComputedStyle(original).display.endsWith("grid")) copy.style.alignContent = "start";
  }
  const last = original.children[i];
  const lastCopy = copy.children[i];
  if (last && lastCopy) dropBelow(last, lastCopy, bottom);
}

const contentEl = (): HTMLElement | null => {
  const all = document.querySelectorAll<HTMLElement>("[data-route-content]");
  return all[all.length - 1] ?? null;
};
const metalEl = (): HTMLElement | null =>
  stage?.querySelector<HTMLElement>(":scope > .m-wipe") ?? null;
const viewport = (): { width: number; height: number } => ({
  width: window.innerWidth,
  height: window.innerHeight,
});

function placeStage(s: HTMLElement): { top: number; left: number } {
  const main = document.getElementById("main")?.getBoundingClientRect();
  const box = stageBox(main ?? { top: 0, left: 0 });
  s.style.top = `${String(box.top)}px`;
  s.style.left = `${String(box.left)}px`;
  return box;
}

/** Ends `coverHeader`'s wait for a scroll. */
let stopFollowing = (): void => undefined;

/**
 * The Wallet can scroll while the shop's copy still closes over it (back to a card far down: `focusNewPage`). On a
 * phone the header scrolls away with it, and the strip the stage had left for it showed the Wallet above the copy
 * (P5-14). So on such a scroll the stage takes the whole screen, the shop's copy stays where it is, and a copy of the
 * header as it was at the press joins it, closing in the same circle. A page that doesn't scroll changes nothing; from
 * 768px there is no header. Call it before the page is written to (it measures).
 */
function coverHeader(
  s: HTMLElement,
  copy: HTMLElement,
  rect: DOMRect,
  box: { top: number; left: number },
): void {
  const main = document.getElementById("main");
  const header = main?.previousElementSibling;
  if (!main || box.top === 0 || !(header instanceof HTMLElement) || !header.matches("header"))
    return;
  const at = header.getBoundingClientRect();
  const kept = header.cloneNode(true) as HTMLElement;
  bare(kept);
  Object.assign(kept.style, {
    position: "absolute",
    left: `${String(at.left - rect.left)}px`,
    top: `${String(at.top - rect.top)}px`,
    width: `${String(at.width)}px`,
    minHeight: `${String(rect.top - at.top)}px`,
    background: "var(--pearl)",
    // The demo badge has its own row above the header (staging): that strip is covered too.
    boxShadow: at.top > 0 ? `0 -${String(at.top)}px 0 var(--pearl)` : "",
  });
  const listening = new AbortController();
  stopFollowing = () => {
    listening.abort();
  };
  const onScroll = (): void => {
    if (main.getBoundingClientRect().top >= box.top) return;
    stopFollowing();
    s.style.top = "0px";
    copy.style.top = `${String(rect.top)}px`;
    copy.append(kept);
  };
  window.addEventListener("scroll", onScroll, { passive: true, signal: listening.signal });
}

function hideStage(): void {
  stopFollowing();
  if (!stage) return;
  for (const a of stage.getAnimations({ subtree: true })) a.cancel();
  stage.hidden = true;
  for (const c of stage.querySelectorAll(":scope > [data-wipe-clone]")) c.remove();
  walletCopy = null;
  const m = metalEl();
  if (m) m.hidden = false;
}

/** The page under a closing wipe back (`cover`), and what gives it back. */
let covered: HTMLElement | null = null;
let uncover = (): void => undefined;

/** How long `cover` waits for a frame at most: well past a slow phone's, well inside the close (520 ms). */
const LAND_MS = 250;

/** What a press, a tap, a click or a long press on the covered page sends. */
const PRESSES = ["pointerdown", "mousedown", "click", "auxclick", "contextmenu"] as const;

/**
 * Takes the hidden page out of reach from the press itself until `uncover` (KI-378). `inert` does that, but it is
 * inherited, so setting it restyles the whole page: together with the closing copy's own first styling that was one
 * 60–69 ms task at 4× CPU. So it lands once the next frame is drawn, and until then (a frame can take 100 ms on a busy
 * phone: time enough for a double press) the input itself is stopped at the window, before React or a link sees it,
 * which costs no styling. Presses are swallowed. A key or focus reaching the page brings `inert` forward instead: the
 * browser then moves on from there itself, so Tab goes to the next thing that can be used, and browser shortcuts
 * (back, reload) still work.
 */
function cover(content: HTMLElement): void {
  uncover();
  covered = content;
  const land = (): void => {
    content.inert = true;
  };
  // A page that draws no frame (Linux WebKit, KI-10; a throttled phone) gets it on time all the same.
  let timer = setTimeout(land, LAND_MS);
  const frame = requestAnimationFrame(() => {
    clearTimeout(timer);
    timer = setTimeout(land);
  });
  const inside = (e: Event): boolean => e.target instanceof Node && content.contains(e.target);
  const swallow = (e: Event): void => {
    if (!inside(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!inside(e)) return;
    land();
    e.stopImmediatePropagation();
    if ((e.key === "Enter" || e.key === " ") && !e.altKey) e.preventDefault();
  };
  const onFocus = (e: FocusEvent): void => {
    if (!inside(e)) return;
    land();
    if (e.target instanceof HTMLElement) e.target.blur();
  };
  const listening = new AbortController();
  const how = { capture: true, signal: listening.signal };
  for (const type of PRESSES) window.addEventListener(type, swallow, how);
  window.addEventListener("keydown", onKey, how);
  window.addEventListener("focusin", onFocus, how);
  uncover = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    listening.abort();
    covered = null;
    uncover = () => undefined;
  };
}

/**
 * A new page is in (`RouteContent`, before it gives the page the focus): the cover was for the old one. Both are the
 * same element, so a cover still on would take the focus off the new page's heading again.
 */
export function liftCover(): void {
  if (covered) covered.inert = false;
  uncover();
}

function unsink(content: HTMLElement | null): void {
  uncover();
  sinking?.cancel();
  sinking = null;
  if (content) {
    content.style.transformOrigin = "";
    content.inert = false;
  }
}

function abandon(): void {
  stopLate();
  clearTimeout(abandonTimer);
  clearTimeout(sparksTimer);
  clearWipe();
  walletCopy = null;
  const content = contentEl();
  if (content) content.style.opacity = "";
  unsink(content);
  const s = stage;
  if (!s || s.hidden) return;
  const fade = anim(s, [{ opacity: 1 }, { opacity: 0 }], { duration: WIPE.reducedFadeMs });
  if (fade) fade.onfinish = hideStage;
  else hideStage();
}

/**
 * A page committed that no wipe was waiting for (a dock tab or browser back before the shop arrived, or back to
 * somewhere other than the Wallet): whatever is on screen of a wipe goes at once, the page un-sinks, nothing waits
 * for the 5 s timeout. Harmless when no wipe is running (`RouteContent` calls it on every other navigation).
 */
export function settleWipe(): void {
  abandon();
}

/**
 * The tap on a Wallet card (its click handler, before the link navigates). Returns whether the wipe started.
 */
export function startWipe(
  href: string,
  event: { clientX: number; clientY: number } | null,
  card: Element,
  now = performance.now(),
): boolean {
  const s = stage;
  const metal = metalEl();
  if (!s || !metal || reducedMotionNow()) return false;
  hideStage();
  const box = placeStage(s);
  const p: Point = wipePoint(event, card.getBoundingClientRect(), box);
  setWipe(href, { x: p.x + box.left, y: p.y + box.top }, now);
  s.style.opacity = "";
  s.hidden = false;
  const vp = viewport();
  const r = wipeRadius(vp.width, vp.height);
  anim(metal, [{ clipPath: circleClip(0, p.x, p.y) }, { clipPath: circleClip(r, p.x, p.y) }], {
    duration: WIPE.durationMs,
    easing: WIPE.easing,
  });
  const content = contentEl();
  unsink(content);
  if (content) {
    const rect = content.getBoundingClientRect();
    const origin = sinkOrigin(rect, vp);
    // Taken now: by the time the shop commits, the Wallet's DOM is gone. Only placed on the stage if needed. Before
    // the page is written to: it measures the page, and measuring after a write styles it again.
    walletCopy = stageCopy(content, rect, box);
    walletCopy.style.transformOrigin = origin;
    content.style.transformOrigin = origin;
    sinking = anim(content, sinkKeyframes(), { duration: WIPE.walletMs });
    // Under the metal the Wallet is invisible: a tap on the gold must not reach its cards (the reference's `open`
    // guard). The dock and rail stay live.
    content.inert = true;
  }
  const at = { x: p.x + box.left, y: p.y + box.top };
  clearTimeout(sparksTimer);
  sparksTimer = setTimeout(() => {
    burst(at.x, at.y, { type: "spark", count: WIPE.sparks.count, speed: WIPE.sparks.speed });
  }, WIPE.sparks.delayMs);
  clearTimeout(abandonTimer);
  abandonTimer = setTimeout(abandon, WIPE.ttlMs);
  return true;
}

const sinkKeyframes = (): Keyframe[] => [
  { transform: "scale(1)", opacity: 1 },
  { transform: `scale(${String(WIPE.walletScale)})`, opacity: WIPE.walletOpacity },
];

const LATE_PARTS = "[data-rise], [data-wipe-bar]";
/** A rise part that streams in later than this after the tap simply appears (the bar's own end: 420 + 900 ms). */
const LATE_WINDOW_MS = WIPE.bar.delayMs + WIPE.bar.ms;

/**
 * The delay for a part that arrived `elapsed` ms after the tap, while the wipe was open (PD-11, C-80), or null
 * to leave it still: a bar fills for what is left of its 420 ms; a rise part rises in its stagger slot unless a
 * part with its index already rose (the page's own header replacing the loading cover's must not rise twice).
 * Once the window is over no part rises any more, but a bar still fills, at once, for as long as the tap is valid: a
 * slow phone or network brings the page after the window, and its member sees the gold arrive too (KI-508).
 */
export function lateDelay(
  part: "bar" | { rise: number },
  elapsed: number,
  risen: ReadonlySet<number>,
): number | null {
  if (part === "bar")
    return elapsed > WIPE.ttlMs ? null : remainingDelay(WIPE.bar.delayMs, elapsed);
  if (elapsed >= LATE_WINDOW_MS) return null;
  if (!Number.isFinite(part.rise) || risen.has(part.rise)) return null;
  return remainingDelay(riseDelay(part.rise), elapsed);
}

/** Ends the watch for the arriving page's late parts: the page has changed again, or its time is up. */
let stopLate = (): void => undefined;

/**
 * The arriving shop content takes the wipe (`RouteContent`, in the commit). Returns the opening animation (the
 * caller cancels it if another navigation comes), or null when no wipe is waiting for `pathname`.
 */
export function openWipe(
  el: HTMLElement,
  pathname: string,
  now = performance.now(),
): Animation | null {
  const w = takeWipe(pathname, now);
  if (!w) return null;
  stopLate();
  clearTimeout(abandonTimer);
  unsink(el);
  if (reducedMotionNow()) {
    hideStage();
    return null;
  }
  // The Wallet is gone with this commit: while the metal still opens, its copy sinks on under it (PD-11).
  const copy = walletCopy;
  walletCopy = null;
  const sinkAt = walletCopyAt(w.elapsed + performance.now() - now);
  const metal = metalEl();
  if (copy && metal && sinkAt !== null) {
    metal.before(copy);
    const sink = anim(copy, sinkKeyframes(), { duration: WIPE.walletMs });
    if (sink) sink.currentTime = sinkAt;
  }
  const rect = el.getBoundingClientRect();
  const x = w.x - rect.left;
  const y = w.y - rect.top;
  const vp = viewport();
  const r = wipeRadius(vp.width, vp.height);
  // Above the stage while it opens, on the page's own ground (the metal shows outside the circle only).
  el.style.position = "relative";
  el.style.zIndex = "16";
  el.style.background = "var(--pearl)";
  // At least down to the screen's bottom: a short page (the loading cover) must not leave metal showing below it.
  el.style.minHeight = `${String(Math.max(0, Math.ceil(vp.height - rect.top)))}px`;
  const open = anim(el, [{ clipPath: circleClip(0, x, y) }, { clipPath: circleClip(r, x, y) }], {
    duration: WIPE.durationMs,
    delay: remainingDelay(WIPE.shopDelayMs, w.elapsed),
    easing: WIPE.easing,
    // Held before it starts (closed), released at the end: a clip left on would crop the page below the fold.
    fill: "backwards",
  });
  const parts: Animation[] = [];
  const risen = new Set<number>();
  const play = (part: HTMLElement, delay: number): void => {
    const bar = part.hasAttribute("data-wipe-bar");
    const a = bar
      ? anim(part, [{ transform: "scaleX(0)" }, { transform: part.style.transform || "none" }], {
          duration: WIPE.bar.ms,
          delay,
          fill: "backwards",
        })
      : anim(
          part,
          [
            { opacity: 0, transform: `translateY(${String(WIPE.rise.fromPx)}px)` },
            { opacity: 1, transform: "none" },
          ],
          { duration: WIPE.rise.ms, delay, fill: "backwards" },
        );
    if (a) parts.push(a);
  };
  for (const part of el.querySelectorAll<HTMLElement>("[data-rise]")) {
    const k = Number(part.dataset.rise);
    risen.add(k);
    play(part, remainingDelay(riseDelay(k), w.elapsed));
  }
  let filled = false;
  for (const bar of el.querySelectorAll<HTMLElement>("[data-wipe-bar]")) {
    filled = true;
    play(bar, remainingDelay(WIPE.bar.delayMs, w.elapsed));
  }
  // The wipe usually opens on the loading cover and the page streams in under it: its new parts take what is
  // left of their schedule (`lateDelay`): until the window is over and the bar has come, or the tap has expired.
  const late = new MutationObserver((records) => {
    const elapsed = w.elapsed + performance.now() - now;
    if (elapsed > WIPE.ttlMs || (filled && elapsed >= LATE_WINDOW_MS) || reducedMotionNow()) {
      stop();
      return;
    }
    for (const r of records) {
      for (const node of r.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const found = node.matches(LATE_PARTS) ? [node] : [];
        for (const part of [...found, ...node.querySelectorAll<HTMLElement>(LATE_PARTS)]) {
          const bar = part.hasAttribute("data-wipe-bar");
          const k = Number(part.dataset.rise);
          const delay = lateDelay(bar ? "bar" : { rise: k }, elapsed, risen);
          if (delay === null) continue;
          if (bar) filled = true;
          else risen.add(k);
          play(part, delay);
        }
      }
    }
  });
  late.observe(el, { childList: true, subtree: true });
  const lateEnd = setTimeout(
    () => {
      stop();
    },
    remainingDelay(WIPE.ttlMs, w.elapsed),
  );
  const stop = (): void => {
    late.disconnect();
    clearTimeout(lateEnd);
  };
  stopLate = stop;
  const reset = (): void => {
    el.style.position = "";
    el.style.zIndex = "";
    el.style.background = "";
    el.style.minHeight = "";
    hideStage();
  };
  if (!open) {
    stop();
    reset();
    return null;
  }
  // A safety net: if the circle's `finished` never settles (a frozen or throttled timeline), the page still
  // leaves the wipe once its time is up (and a second).
  const guard = setTimeout(
    reset,
    remainingDelay(WIPE.shopDelayMs, w.elapsed) + WIPE.durationMs + 1000,
  );
  const done = (): void => {
    clearTimeout(guard);
    reset();
  };
  // Every part lands with the circle's end or later: if the circle is cancelled (another navigation), they go too.
  open.finished.then(done, () => {
    stop();
    for (const a of parts) a.cancel();
    done();
  });
  return open;
}

/**
 * The shop's back button (its click handler, before the link navigates to the Wallet): a copy of the shop closes
 * onto the button on the stage while the Wallet arrives underneath. Returns whether it started; a second press while
 * the page is already covered starts nothing.
 */
export function wipeBack(
  href: string,
  event: { clientX: number; clientY: number } | null,
  button: Element,
  now = performance.now(),
): boolean {
  const s = stage;
  const content = contentEl();
  if (!s || !content || content === covered || reducedMotionNow()) return false;
  clearTimeout(abandonTimer);
  stopLate();
  // Back during the forward wipe: stop it where it is.
  for (const a of content.getAnimations()) a.cancel();
  content.style.position = "";
  content.style.zIndex = "";
  content.style.background = "";
  content.style.minHeight = "";
  unsink(content);
  hideStage();
  const box = placeStage(s);
  const rect = content.getBoundingClientRect();
  // Read before the page is written to: read after, it forces the copy and the page to be styled in this handler.
  const p = wipePoint(event, button.getBoundingClientRect(), rect);
  const clone = stageCopy(content, rect, box);
  clone.style.background = "var(--pearl)";
  coverHeader(s, clone, rect, box);
  const metal = metalEl();
  if (metal) metal.hidden = true;
  s.append(clone);
  s.style.opacity = "";
  s.hidden = false;
  // The real shop underneath hides until the Wallet replaces it, so a slow network shows the page's ground; hidden
  // means untouchable too (code review MED-1, P1-B close): `returnWipe` or `abandon` (via `unsink`) lift it.
  content.style.opacity = "0";
  cover(content);
  const vp = viewport();
  const r = wipeRadius(vp.width, vp.height);
  const close = anim(
    clone,
    [{ clipPath: circleClip(r, p.x, p.y) }, { clipPath: circleClip(0, p.x, p.y) }],
    {
      duration: WIPE.back.ms,
      easing: WIPE.easing,
    },
  );
  setWipeBack(href, now);
  if (close) {
    // A safety net, as for the circle in: if the close's `finished` never settles (a frozen or throttled
    // timeline: no frames drawn), the copy still leaves once its time is up (and half a second), so a frozen
    // close never keeps the stage over the page. A newer wipe has removed this copy already: nothing to do.
    const guard = setTimeout(() => {
      if (clone.isConnected) hideStage();
    }, WIPE.back.ms + 500);
    close.onfinish = () => {
      clearTimeout(guard);
      hideStage();
    };
  } else hideStage();
  abandonTimer = setTimeout(abandon, WIPE.ttlMs);
  return true;
}

/** The Wallet's content after a wipe back (`RouteContent`): it rises from the sunk state instead of sliding. */
export function returnWipe(
  el: HTMLElement,
  pathname: string,
  now = performance.now(),
): Animation | null {
  const back = takeWipeBack(pathname, now);
  if (!back) return null;
  clearTimeout(abandonTimer);
  uncover();
  el.style.opacity = "";
  el.inert = false;
  if (reducedMotionNow()) return null;
  el.style.transformOrigin = sinkOrigin(el.getBoundingClientRect(), viewport());
  const a = anim(
    el,
    [
      { transform: `scale(${String(WIPE.walletScale)})`, opacity: WIPE.walletOpacity },
      { transform: "scale(1)", opacity: 1 },
    ],
    {
      duration: WIPE.back.ms,
      delay: remainingDelay(WIPE.back.walletDelayMs, back.elapsed),
      fill: "backwards",
    },
  );
  const done = (): void => {
    el.style.transformOrigin = "";
  };
  a?.finished.then(done, done);
  return a;
}
