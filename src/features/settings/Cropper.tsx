"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Slider } from "@/components/ui/Slider";
import {
  CROP_ASPECT,
  clampView,
  coverScale,
  outputSize,
  outputType,
  sourceRect,
  zoomTo,
  ZOOM_MAX,
  type CropPurpose,
  type CropView,
  type Size,
} from "./crop";

const TITLES: Readonly<Record<CropPurpose, string>> = {
  logo: "Crop your logo",
  cover: "Crop your cover photo",
  gallery: "Crop your photo",
  reward: "Crop the reward picture",
  offer_banner: "Crop your banner",
};
const KEY_STEP = 10;
const START: CropView = { zoom: 1, x: 0, y: 0 };

/** Draws the framed part of the image at its output size (P2-05 crop.ts); JPEG gets a white backing. */
async function render(
  img: HTMLImageElement,
  view: CropView,
  frame: Size,
  purpose: CropPurpose,
  type: string,
): Promise<Blob | null> {
  const natural = { w: img.naturalWidth, h: img.naturalHeight };
  const rect = sourceRect(view, natural, frame);
  const out = outputSize(rect, purpose);
  const canvas = document.createElement("canvas");
  canvas.width = out.w;
  canvas.height = out.h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const mime = outputType(purpose, type);
  if (mime === "image/jpeg") {
    ctx.fillStyle = "white"; // the backing behind a transparent source in a JPEG, not a UI colour
    ctx.fillRect(0, 0, out.w, out.h);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, out.w, out.h);
  return new Promise((resolve) => {
    canvas.toBlob(resolve, mime, 0.9);
  });
}

/**
 * The photo cropper (P2-05): a frame in the purpose's shape (logo 1:1, cover 16:9, gallery 4:3; DECISIONS 1 Dec).
 * Drag (or arrow keys) to move the photo, the slider (or +/−) to zoom; the photo always covers the frame. "Use
 * photo" draws the crop in the browser, so the upload is already the right shape and no larger than needed; the
 * server still checks and re-encodes everything. A file the browser can't decode (HEIC outside Safari) calls
 * `onUndecodable` instead, and the image job centre-crops it.
 */
export function Cropper({
  file,
  purpose,
  onCancel,
  onCropped,
  onUndecodable,
}: {
  /** The chosen file; null keeps the dialog closed. */
  file: File | null;
  purpose: CropPurpose;
  onCancel: () => void;
  onCropped: (blob: Blob) => void;
  onUndecodable: (file: File) => void;
}): React.JSX.Element | null {
  const [url, setUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [frame, setFrame] = useState<Size | null>(null);
  const [view, setView] = useState<CropView>(START);
  const [busy, setBusy] = useState(false);
  const img = useRef<HTMLImageElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; from: CropView } | null>(null);
  const aspect = CROP_ASPECT[purpose];

  // A fresh object URL per file, decoded off-screen first so an undecodable one never opens the dialog.
  useEffect(() => {
    if (!file) return;
    const u = URL.createObjectURL(file);
    const probe = new Image();
    let live = true;
    probe.onload = () => {
      if (!live) return;
      img.current = probe;
      setNatural({ w: probe.naturalWidth, h: probe.naturalHeight });
      setView(START);
      setUrl(u);
    };
    probe.onerror = () => {
      if (live) onUndecodable(file);
    };
    probe.src = u;
    return () => {
      live = false;
      URL.revokeObjectURL(u);
      setUrl(null);
      setNatural(null);
      img.current = null;
    };
    // onUndecodable is the caller's; a new function identity must not reload the same file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = (): void => {
      const w = Math.round(el.getBoundingClientRect().width);
      setFrame((f) => (f?.w === w ? f : { w, h: Math.round(w / aspect) }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [aspect, url]);

  const ready = url !== null && natural !== null && frame !== null;
  const apply = (v: CropView): void => {
    if (natural && frame) setView(clampView(v, natural, frame));
  };

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    if (drag.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    apply({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  }
  function onPointerEnd(e: React.PointerEvent<HTMLDivElement>): void {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (!natural || !frame) return;
    const pan: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    };
    const p = pan[e.key];
    if (p) {
      e.preventDefault();
      apply({ ...view, x: view.x + p[0], y: view.y + p[1] });
    } else if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      setView(zoomTo(view, view.zoom + (e.key === "-" ? -0.25 : 0.25), natural, frame));
    }
  }

  const scale = natural && frame ? coverScale(natural, frame) * view.zoom : 1;
  const shown = natural ? { w: natural.w * scale, h: natural.h * scale } : { w: 0, h: 0 };
  const left = frame ? frame.w / 2 + view.x - shown.w / 2 : 0;
  const top = frame ? frame.h / 2 + view.y - shown.h / 2 : 0;

  return (
    <Modal
      open={file !== null && url !== null}
      onClose={onCancel}
      title={TITLES[purpose]}
      description="Drag to move the photo, and zoom to fit."
      footer={
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="ghost" size={46} celebrate={false} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size={46}
            loading={busy}
            celebrate={false}
            disabled={!ready}
            onClick={async () => {
              if (!img.current || !frame || !file) return false;
              setBusy(true);
              try {
                const blob = await render(img.current, view, frame, purpose, file.type);
                if (!blob) return false;
                onCropped(blob);
                return true;
              } finally {
                setBusy(false);
              }
            }}
            data-testid="cropper-use"
          >
            Use photo
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid="cropper">
        <div
          ref={box}
          role="application"
          aria-roledescription="photo cropper"
          aria-label="Photo position. Arrow keys move it; plus and minus zoom."
          tabIndex={0}
          className="bg-surface-2 relative w-full cursor-grab touch-none overflow-hidden rounded-xl select-none focus-visible:outline-2 focus-visible:outline-offset-2 active:cursor-grabbing"
          style={{
            aspectRatio: String(aspect),
            borderRadius: purpose === "logo" ? "9999px" : undefined,
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={onKeyDown}
          data-testid="cropper-frame"
        >
          {url ? (
            // A local object URL of the owner's own file, never an optimisable asset.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt=""
              draggable={false}
              className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left"
              style={{
                width: shown.w,
                height: shown.h,
                transform: `translate3d(${String(left)}px, ${String(top)}px, 0)`,
              }}
            />
          ) : null}
        </div>
        <Slider
          label="Zoom"
          min={1}
          max={ZOOM_MAX}
          step={0.05}
          value={view.zoom}
          format={(v) => `${v.toFixed(1)}×`}
          valueText={(v) => `${v.toFixed(1)} times`}
          disabled={!ready}
          onChange={(z) => {
            if (natural && frame) setView(zoomTo(view, z, natural, frame));
          }}
        />
        {purpose === "logo" ? (
          <p className="text-small text-ink-2">Your logo shows in a circle, so keep it centred.</p>
        ) : null}
      </div>
    </Modal>
  );
}
