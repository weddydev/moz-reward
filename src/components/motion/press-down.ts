import { type RefObject, useEffect } from "react";

/** A control that can't act now (disabled or busy) neither presses, ripples nor leans (PD-04 design review). */
export const inert = (el: Element): boolean =>
  el.matches(':disabled, [aria-busy="true"], [aria-disabled="true"]');

/** `.down` on the element while it is pressed (molten.css: scale .93 on the spring). Returns its clean-up. */
export function pressDown(el: HTMLElement): () => void {
  const down = (e: PointerEvent): void => {
    if (e.button === 0 && !inert(el)) el.classList.add("down");
  };
  const up = (): void => {
    el.classList.remove("down");
  };
  const ups = ["pointerup", "pointercancel", "pointerleave"] as const;
  el.addEventListener("pointerdown", down);
  for (const t of ups) el.addEventListener(t, up);
  return () => {
    el.removeEventListener("pointerdown", down);
    for (const t of ups) el.removeEventListener(t, up);
    up();
  };
}

/**
 * The press alone, for a plain `<button className={buttonClasses()}>` on a page that can't afford `Button`'s ripple,
 * sparks and lean in its first load (P5-14): `usePress` (press.ts) without the particle and haptics code.
 */
export function usePressDown(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => (ref.current ? pressDown(ref.current) : undefined), [ref]);
}
