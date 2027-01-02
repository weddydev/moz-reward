import { celebrate, ripple } from "@/lib/motion/press";
import { magnetic } from "./press";
import { inert } from "./press-down";

/**
 * What `Button`'s molten variant adds to a press, for a plain molten `<button>` that loads it after the page
 * (`RouteError`, which every page carries): the ripple from the press point, or from the centre for a key press, the
 * lean and pointer light on fine pointers, and the sparks and coins of the first click. Returns its clean-up.
 */
export function moltenPress(el: HTMLElement): () => void {
  const down = (e: PointerEvent): void => {
    if (e.button === 0 && !inert(el)) ripple(el, e);
  };
  const key = (e: KeyboardEvent): void => {
    if (!e.repeat && (e.key === "Enter" || e.key === " ")) ripple(el);
  };
  const click = (e: MouseEvent): void => {
    celebrate(el, e);
  };
  el.addEventListener("pointerdown", down);
  el.addEventListener("keydown", key);
  el.addEventListener("click", click, { once: true });
  const still = magnetic(el);
  return () => {
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("keydown", key);
    el.removeEventListener("click", click);
    still?.();
  };
}
