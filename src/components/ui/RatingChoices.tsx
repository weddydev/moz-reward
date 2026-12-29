"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

// Layout effects only run in the browser.
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * The two choices every rating gets, in this order and look (COMPLIANCE §1: no review gating). The second keeps
 * COMPLIANCE §1's wording, "Send to the shop privately", over the reference's "Send privately" (COMPLIANCE
 * outranks the reference; DECISIONS 23 Nov).
 */
export const RATING_CHOICES = ["Post on Google", "Send to the shop privately"] as const;
export type RatingChoice = (typeof RATING_CHOICES)[number];

/**
 * The equal choices (reference `.rate-actions`): they pop in again for every new rating (.5 s spring, the second
 * .06 s later) and are the same for 1 to 5. Before a rating they keep their space, invisible and inert.
 */
export function RatingChoices<Choice extends string>({
  rating,
  onChoice,
  choices,
  disabled = [],
}: {
  /** 0 = not rated yet, else 1–5. */
  rating: number;
  onChoice?: (choice: Choice) => void;
  /** The buttons' labels, in order: `RATING_CHOICES`, one of them, or the review pop-up's own two (P5-14 W8). */
  choices: readonly Choice[];
  disabled?: readonly Choice[];
}): React.JSX.Element {
  const actions = useRef<HTMLDivElement>(null);
  const shown = useRef(rating);

  useBrowserLayoutEffect(() => {
    if (shown.current === rating) return;
    shown.current = rating;
    const el = actions.current;
    if (!el || rating === 0) return;
    // The same CSS animation, restarted.
    el.removeAttribute("data-show");
    el.getBoundingClientRect(); // style now, so the animation starts over
    el.setAttribute("data-show", "");
  }, [rating]);

  return (
    <div
      ref={actions}
      className="m-rate-actions"
      data-show={rating === 0 ? undefined : ""}
      style={choices.length === 1 ? { gridTemplateColumns: "1fr" } : undefined}
      inert={rating === 0}
    >
      {choices.map((choice) => (
        <button
          key={choice}
          type="button"
          disabled={disabled.includes(choice)}
          // Inline: the pop-in holds the opacity, so a disabled choice dims by colour.
          style={
            disabled.includes(choice)
              ? { color: "var(--ink-2)", borderColor: "var(--line)", cursor: "default" }
              : undefined
          }
          onClick={() => {
            onChoice?.(choice);
          }}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}
