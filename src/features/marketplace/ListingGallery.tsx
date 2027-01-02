"use client";

import { useRef, useState } from "react";
import { cx } from "@/lib/cx";
import type { ListingPhoto } from "@/lib/marketplace/feed";
import { ListingPhotoImage } from "./ListingPhotoImage";
import "./market.css";

/**
 * A listing's photos (screen 10): one at a time, swiped (scroll snap, the browser's own gesture) with "1 / 5"; from
 * the tablet width (768 px) a row of thumbnails steps through them, so a mouse can too (P4-A close D10). The first
 * photo loads at once, the rest lazily. Scrolling to a thumbnail's photo is instant under reduced motion.
 */
export function ListingGallery({
  photos,
  title,
}: {
  /** One or more: a listing without photos gets `NoPhotoGallery`, drawn on the server. */
  photos: readonly ListingPhoto[];
  title: string;
}): React.JSX.Element {
  const slides = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);

  function onScroll(): void {
    const el = slides.current;
    if (!el || el.clientWidth === 0) return;
    setIndex(Math.min(photos.length - 1, Math.round(el.scrollLeft / el.clientWidth)));
  }

  function show(i: number): void {
    const el = slides.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
    setIndex(i);
  }

  return (
    <div className="flex flex-col gap-3" data-testid="listing-gallery">
      <div className="m-listing-gallery">
        <div
          ref={slides}
          className="m-listing-slides"
          onScroll={onScroll}
          role="group"
          aria-roledescription="gallery"
          aria-label={`Photos of ${title}`}
          tabIndex={0}
        >
          {photos.map((p, i) => (
            <div
              key={p.url}
              role="group"
              aria-roledescription="slide"
              aria-label={`Photo ${String(i + 1)} of ${String(photos.length)}`}
            >
              <ListingPhotoImage
                photo={p}
                sizes="(min-width: 1024px) 560px, 100vw"
                eager={i === 0}
              />
            </div>
          ))}
        </div>
        {photos.length > 1 ? (
          <span className="m-listing-count" aria-hidden="true">
            {index + 1} / {photos.length}
          </span>
        ) : null}
      </div>
      {photos.length > 1 ? (
        <ul className="hidden gap-2 md:flex" aria-label="Choose a photo">
          {photos.map((p, i) => (
            <li key={p.url} className="w-1/5">
              <button
                type="button"
                onClick={() => {
                  show(i);
                }}
                aria-label={`Show photo ${String(i + 1)}`}
                aria-current={i === index ? "true" : undefined}
                className={cx(
                  "pressable block aspect-square w-full overflow-hidden rounded-md border-2",
                  i === index ? "border-gold" : "border-transparent",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.url}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
