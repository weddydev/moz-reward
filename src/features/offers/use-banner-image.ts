"use client";

import { useEffect, useMemo, useState } from "react";
import type { BannerSpec } from "@/lib/offers/banner-spec";
import { bannerArtSvg, bannerSvg, type GlyphTable } from "@/lib/offers/banner-svg";
import type { BannerTemplateId } from "@/lib/offers/banner-templates";
import { svgDataUri } from "./editor-model";

let glyphs: Promise<GlyphTable> | null = null;

/** The glyph outlines (about 270 KB), fetched once, the first time a banner preview needs them. */
function loadGlyphs(): Promise<GlyphTable> {
  glyphs ??= import("@/lib/offers/banner-glyphs.json")
    .then((m) => m.default)
    .catch((err: unknown) => {
      glyphs = null; // offline or a failed chunk: the next preview tries again
      throw err;
    });
  return glyphs;
}

/**
 * The live banner for the preview (P3-04 plan §4): the very SVG the worker renders (`bannerSvg`: template art and
 * glyph outlines from the committed tables, no fonts), so the preview and the published image match. It is shown
 * through an `<img>` data URI, never as markup in the page (SECURITY §4). Until the outlines arrive, or while the
 * spec isn't valid, the template's art alone.
 */
export function useBannerImage(spec: BannerSpec | null, template: BannerTemplateId): string {
  const [table, setTable] = useState<GlyphTable | null>(null);
  useEffect(() => {
    let live = true;
    loadGlyphs().then(
      (t) => {
        if (live) setTable(t);
      },
      () => {
        // The art alone stays up; the published image is rendered on the server either way.
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return useMemo(
    () => svgDataUri(spec && table ? bannerSvg(spec, table).svg : bannerArtSvg(template)),
    [spec, table, template],
  );
}

/** A template's art as an `<img>` source (the builder's template tiles). */
export const templateArtUri = (id: BannerTemplateId): string => svgDataUri(bannerArtSvg(id));
