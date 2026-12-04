"use client";

import { useLayoutEffect, useRef } from "react";
import { anim, reducedMotionNow } from "@/lib/motion/anim";
import { springEasing } from "@/lib/motion/controls";
import { digitKeyframes, VAULT } from "@/lib/motion/vault";

/** A one-time code's characters, flipping in one by one (DESIGN §8.6; reference `.digits`). Reduced motion: a fade. */
export function CodeDigits({ code, label }: { code: string; label: string }): React.JSX.Element {
  const digits = useRef<HTMLDivElement>(null);

  // Before the digits are first painted.
  useLayoutEffect(() => {
    const spans = digits.current?.querySelectorAll("span") ?? [];
    const reduced = reducedMotionNow();
    spans.forEach((s, k) => {
      anim(s, reduced ? [{ opacity: 0 }, { opacity: 1 }] : digitKeyframes(), {
        duration: VAULT.redeem.digitMs,
        delay: k * VAULT.redeem.staggerMs,
        easing: springEasing(),
      });
    });
  }, [code]);

  return (
    <div
      ref={digits}
      className="m-digits"
      role="img"
      aria-label={`${label} ${code.split("").join(" ")}`}
    >
      {code.split("").map((d, i) => (
        <span key={i} aria-hidden="true">
          {d}
        </span>
      ))}
    </div>
  );
}
