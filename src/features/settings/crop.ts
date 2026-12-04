/**
 * The photo cropper's geometry (P2-05 Settings): pure, so the maths is tested apart from the canvas. The frame is
 * the visible crop window; the image is drawn to cover it at `zoom` (1 = just covers) and moved by an offset of its
 * centre from the frame's. The image job crops logos to a square again and re-encodes everything, so this crop is
 * the owner's framing, never a security boundary (DECISIONS 1 Dec).
 */

export type CropPurpose = "logo" | "cover" | "gallery" | "reward" | "offer_banner";
export type Size = { w: number; h: number };
export type CropView = { zoom: number; x: number; y: number };
export type SourceRect = { sx: number; sy: number; sw: number; sh: number };

/**
 * Logo square (avatars, cover badge); cover a wide banner; gallery 4:3 (the landing's desktop hero shape); the
 * loyalty main reward's picture square (C-61); an offer banner 16:9, shown uncropped everywhere (P3-04).
 */
export const CROP_ASPECT: Readonly<Record<CropPurpose, number>> = {
  logo: 1,
  cover: 16 / 9,
  gallery: 4 / 3,
  reward: 1,
  offer_banner: 16 / 9,
};

/** The widest the browser sends: the job's largest output (process.ts SIZES) at 2× for the logo. */
export const CROP_OUTPUT_WIDTH: Readonly<Record<CropPurpose, number>> = {
  logo: 1024,
  cover: 1920,
  gallery: 1280,
  reward: 1024,
  // The rendered banners' size (1600 × 900).
  offer_banner: 1600,
};

export const ZOOM_MAX = 4;

/** The scale at which the image just covers the frame. */
export const coverScale = (img: Size, frame: Size): number =>
  Math.max(frame.w / img.w, frame.h / img.h);

/** Keeps zoom in [1, ZOOM_MAX] and the offset where the image still covers the whole frame. */
export function clampView(v: CropView, img: Size, frame: Size): CropView {
  const zoom = Math.min(ZOOM_MAX, Math.max(1, Number.isFinite(v.zoom) ? v.zoom : 1));
  const s = coverScale(img, frame) * zoom;
  const maxX = Math.max(0, (img.w * s - frame.w) / 2);
  const maxY = Math.max(0, (img.h * s - frame.h) / 2);
  const clamp = (n: number, m: number) => (Number.isFinite(n) ? Math.min(m, Math.max(-m, n)) : 0);
  return { zoom, x: clamp(v.x, maxX), y: clamp(v.y, maxY) };
}

/** Zooms about the frame's centre, so what sits in the middle stays there. */
export function zoomTo(v: CropView, zoom: number, img: Size, frame: Size): CropView {
  const ratio = Math.min(ZOOM_MAX, Math.max(1, zoom)) / v.zoom;
  return clampView({ zoom, x: v.x * ratio, y: v.y * ratio }, img, frame);
}

/** The part of the source image the frame shows, in source pixels (clamped inside the image). */
export function sourceRect(v: CropView, img: Size, frame: Size): SourceRect {
  const c = clampView(v, img, frame);
  const s = coverScale(img, frame) * c.zoom;
  const left = frame.w / 2 + c.x - (img.w * s) / 2;
  const top = frame.h / 2 + c.y - (img.h * s) / 2;
  const sw = Math.min(img.w, frame.w / s);
  const sh = Math.min(img.h, frame.h / s);
  return {
    sx: Math.min(img.w - sw, Math.max(0, -left / s)),
    sy: Math.min(img.h - sh, Math.max(0, -top / s)),
    sw,
    sh,
  };
}

/** The canvas size to draw the crop at: never wider than the purpose needs, never upscaled, at least 1 px. */
export function outputSize(rect: SourceRect, purpose: CropPurpose): Size {
  const w = Math.max(1, Math.round(Math.min(CROP_OUTPUT_WIDTH[purpose], rect.sw)));
  return { w, h: Math.max(1, Math.round(w / CROP_ASPECT[purpose])) };
}

/** Logos may be transparent: keep PNG for them when the source could carry alpha; everything else is a JPEG. */
export const outputType = (purpose: CropPurpose, sourceType: string): "image/png" | "image/jpeg" =>
  purpose === "logo" && (sourceType === "image/png" || sourceType === "image/webp")
    ? "image/png"
    : "image/jpeg";
