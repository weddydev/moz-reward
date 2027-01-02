"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Shows `fallback` in place of the photo inside it when that can't load, never the browser's broken-image glyph.
 * The check also catches an image that failed before hydration (`complete` with no pixels), when React never saw
 * its `error` event. `src` names the photo: a new one gets its own chance. Adds no box (`contents`).
 */
export function PhotoGuard({
  src,
  fallback,
  children,
}: {
  src: string;
  fallback: React.ReactNode;
  /** The `<img>`, or the `<picture>` around it. */
  children: React.ReactNode;
}): React.ReactNode {
  const box = useRef<HTMLSpanElement>(null);
  const [broken, setBroken] = useState<string | null>(null);
  useEffect(() => {
    const img = box.current?.querySelector("img");
    if (!img) return;
    const fail = (): void => {
      setBroken(src);
    };
    if (img.complete && img.naturalWidth === 0) fail();
    img.addEventListener("error", fail);
    return () => {
      img.removeEventListener("error", fail);
    };
  }, [src]);
  if (broken === src) return fallback;
  return (
    <span ref={box} className="contents">
      {children}
    </span>
  );
}
