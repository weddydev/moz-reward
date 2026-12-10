import { colourTokens as C } from "@/styles/tokens";
import { STACK, type StackState } from "./stack";

/**
 * Draws a Stack the Gold state on a `<canvas>` (PRODUCT §12). Crisp at any DPR: the backing store is the CSS size
 * × devicePixelRatio and everything is drawn in logical units under one transform. Each frame draws only filled
 * rectangles and pre-rendered bar strips (no gradients, paths or text built per frame), so a frame costs well
 * under a millisecond and allocates nothing that grows.
 */

/** Logical x range on screen: every bar position the game can reach (the base bar's range, `rangeOf`). */
export const VIEW = {
  left: STACK.startX - STACK.startW,
  right: STACK.startX + 2 * STACK.startW,
} as const;
const VIEW_W = VIEW.right - VIEW.left;
/** The top bar sits this far up the canvas (0 = bottom, 1 = top), leaving room for the sliding bar above it. */
const TOP_AT = 0.58;
/** A perfect drop's glow: how long it fades (reduced motion: shorter, no growth). */
export const GLOW_MS = { full: 320, reduced: 150 } as const;

export type Size = { cssW: number; cssH: number; dpr: number };

export type Renderer = {
  resize(size: Size): void;
  draw(state: StackState, reduced: boolean): void;
  /** Screen (CSS px) centre of the top bar, for a particle burst on a perfect drop. */
  topCentre(state: StackState): { x: number; y: number };
};

/** One bar strip (gold body, light top edge, deep bottom edge) rendered once per size, then copied per bar. */
function barStrip(widthPx: number, heightPx: number, light: boolean): HTMLCanvasElement {
  const strip = document.createElement("canvas");
  strip.width = Math.max(1, Math.ceil(widthPx));
  strip.height = Math.max(1, Math.ceil(heightPx));
  const g = strip.getContext("2d");
  if (!g) return strip;
  const h = strip.height;
  const body = g.createLinearGradient(0, 0, 0, h);
  body.addColorStop(0, light ? C["gold-light"] : C["gold-bright"]);
  body.addColorStop(0.55, C.gold);
  body.addColorStop(1, C["gold-deep"]);
  g.fillStyle = body;
  g.fillRect(0, 0, strip.width, h);
  g.fillStyle = C["gold-light"];
  g.fillRect(0, 0, strip.width, Math.max(1, Math.round(h * 0.12)));
  g.fillStyle = C["gold-deep"];
  g.fillRect(
    0,
    h - Math.max(1, Math.round(h * 0.08)),
    strip.width,
    Math.max(1, Math.round(h * 0.08)),
  );
  return strip;
}

export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  const ctx = canvas.getContext("2d", { alpha: true });
  let size: Size = { cssW: 1, cssH: 1, dpr: 1 };
  /** Device px per logical unit. */
  let k = 1;
  let barPx = 1;
  let strip: HTMLCanvasElement | null = null;
  let moving: HTMLCanvasElement | null = null;

  /** Device-pixel y of a level's top edge, given the camera. */
  const levelY = (level: number, camera: number): number => {
    const top = size.cssH * size.dpr * (1 - TOP_AT);
    return top + (STACK.cameraLag - (level - camera)) * barPx;
  };
  const px = (x: number): number => (x - VIEW.left) * k;

  return {
    resize(next) {
      size = next;
      canvas.width = Math.max(1, Math.round(next.cssW * next.dpr));
      canvas.height = Math.max(1, Math.round(next.cssH * next.dpr));
      k = canvas.width / VIEW_W;
      barPx = Math.round(STACK.barH * k);
      strip = barStrip(canvas.width, barPx, false);
      moving = barStrip(canvas.width, barPx, true);
    },

    draw(s, reduced) {
      if (!ctx || !strip || !moving) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const h = barPx;
      const gap = Math.max(1, Math.round(h * 0.06));
      // Placed bars that can be on screen (the camera keeps the top in view; older ones scroll off the bottom).
      const rows = Math.ceil(canvas.height / h) + 1;
      const first = Math.max(0, s.bars.length - rows);
      for (let i = first; i < s.bars.length; i += 1) {
        const b = s.bars[i];
        if (!b) continue;
        const y = levelY(i, s.camera);
        if (y > canvas.height) continue;
        const x = Math.round(px(b.x));
        const w = Math.max(1, Math.round(b.w * k));
        ctx.drawImage(strip, x, 0, w, h, x, Math.round(y), w, h - gap);
      }
      // Falling (or, under reduced motion, fading) slices.
      for (const c of s.slices) {
        const life = reduced ? STACK.slice.fadeMs : STACK.slice.fallMs;
        ctx.globalAlpha = Math.max(0, 1 - c.age / life);
        const x = Math.round(px(c.x));
        const w = Math.max(1, Math.round(c.w * k));
        ctx.drawImage(
          strip,
          x,
          0,
          w,
          h,
          x,
          Math.round(levelY(c.level, s.camera) + c.y * k),
          w,
          h - gap,
        );
      }
      ctx.globalAlpha = 1;
      // The sliding bar.
      if (s.phase === "playing") {
        const x = Math.round(px(s.moving.x));
        const w = Math.max(1, Math.round(s.moving.w * k));
        ctx.drawImage(
          moving,
          x,
          0,
          w,
          h,
          x,
          Math.round(levelY(s.bars.length, s.camera)),
          w,
          h - gap,
        );
      }
      // A perfect drop glows on the top bar and fades.
      const d = s.lastDrop;
      if (d?.perfect) {
        const ms = reduced ? GLOW_MS.reduced : GLOW_MS.full;
        const t = (s.t - d.at) / ms;
        if (t < 1) {
          const top = s.bars[s.bars.length - 1];
          if (top) {
            const grow = reduced ? 0 : Math.round(t * h * 0.5);
            ctx.globalAlpha = 0.55 * (1 - t);
            ctx.fillStyle = C["gold-light"];
            ctx.fillRect(
              Math.round(px(top.x)) - grow,
              Math.round(levelY(s.bars.length - 1, s.camera)) - grow,
              Math.round(top.w * k) + 2 * grow,
              h - gap + 2 * grow,
            );
            ctx.globalAlpha = 1;
          }
        }
      }
    },

    topCentre(s) {
      const top = s.bars[s.bars.length - 1] ?? { x: STACK.startX, w: STACK.startW };
      return {
        x: (px(top.x) + (top.w * k) / 2) / size.dpr,
        y: levelY(s.bars.length - 1, s.camera) / size.dpr,
      };
    },
  };
}
