"use client";

import { PhotoGuard } from "./PhotoGuard";
import { ShopImage } from "./ShopImage";
import type { ComponentProps } from "react";

/**
 * A shop's cover photo that steps aside when it can't load (a missing or broken file): the cover's own ground
 * shows instead of the browser's broken-image glyph (WebKit draws a "?"; PD-A QA).
 * A logo or reward picture names its `fallback` (the shop's coin).
 */
export function CoverPhoto({
  fallback = null,
  ...props
}: ComponentProps<typeof ShopImage> & { fallback?: React.ReactNode }): React.ReactNode {
  return (
    <PhotoGuard src={props.src} fallback={fallback}>
      <ShopImage {...props} />
    </PhotoGuard>
  );
}
