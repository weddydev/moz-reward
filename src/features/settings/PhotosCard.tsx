"use client";

import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { CoverPhoto } from "@/components/ui/CoverPhoto";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { ShopCoin, ShopImage } from "@/components/ui/ShopImage";
import { toast } from "@/components/ui/Toast";
import {
  contentTypeOf,
  precheck,
  uploadImage,
  type UploadPhase,
} from "@/features/uploads/upload-client";
import { GALLERY_MAX, UPLOAD_CONTENT_TYPES } from "@/lib/uploads";
import { removeGalleryPhotoAction, removeShopPhotoAction, reorderGalleryAction } from "./actions";
import { Cropper } from "./Cropper";
import { SettingsCard } from "./SettingsCard";
import type { CropPurpose } from "./crop";

export type GalleryPhotoView = { id: string; url: string | null };

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".heic", ".heif"].join(",");
const PHASE_WORDS: Readonly<Record<UploadPhase, string>> = {
  preparing: "Getting ready…",
  uploading: "Uploading…",
  processing: "Processing…",
};
const UNREADABLE = "We couldn't open that photo. Choose another one.";
const HEIC = new Set(["image/heic", "image/heif"]);

type Working = { purpose: CropPurpose; phase: UploadPhase };

/**
 * Logo, cover and gallery photos (PRODUCT §14; P2-05 pipeline). A chosen file is checked, cropped in the browser
 * to its slot's shape, uploaded with a presigned PUT and processed by the image job, which puts it live (the old
 * photo stays until the new one is ready). Gallery: up to 6, moved earlier or later with buttons, removed one at a
 * time.
 */
export function PhotosCard({
  shopId,
  shopName,
  logoUrl,
  coverUrl,
  gallery,
}: {
  shopId: string;
  shopName: string;
  logoUrl: string | null;
  coverUrl: string | null;
  gallery: GalleryPhotoView[];
}): React.JSX.Element {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [target, setTarget] = useState<CropPurpose>("logo");
  const [file, setFile] = useState<File | null>(null);
  const [working, setWorking] = useState<Working | null>(null);
  const [order, setOrder] = useState(gallery);
  // A refresh brings the server's gallery: it replaces the local order (React's "adjust state on a prop change").
  const [seen, setSeen] = useState(gallery);
  if (seen !== gallery) {
    setSeen(gallery);
    setOrder(gallery);
  }
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );
  const full = order.length >= GALLERY_MAX;

  function choose(purpose: CropPurpose): void {
    setTarget(purpose);
    input.current?.click();
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const f = e.target.files?.[0];
    e.target.value = ""; // choosing the same file again still fires
    if (!f) return;
    const refused = precheck(f);
    if (refused) {
      toast(refused, "error");
      return;
    }
    setFile(f);
  }

  async function upload(blob: Blob, purpose: CropPurpose): Promise<void> {
    setFile(null);
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setWorking({ purpose, phase: "preparing" });
    try {
      const out = await uploadImage({
        shopId,
        purpose,
        file: blob,
        signal: ctl.signal,
        onPhase: (phase) => {
          setWorking({ purpose, phase });
        },
      });
      if (out.ok) {
        toast(purpose === "gallery" ? "Photo added." : "Photo updated.", "success");
        router.refresh();
      } else {
        toast(out.message, "error");
      }
    } catch {
      // Aborted: the page is going away or a newer upload replaced this one.
    } finally {
      if (abort.current === ctl) {
        abort.current = null;
        setWorking(null);
      }
    }
  }

  async function run(
    call: () => Promise<{ ok: boolean; error?: { message: string } }>,
    done: string,
  ): Promise<boolean> {
    const res = await call();
    if (!res.ok) {
      toast(res.error?.message ?? "That didn't save. Try again.", "error");
      router.refresh();
      return false;
    }
    toast(done, "success");
    router.refresh();
    return true;
  }

  async function move(index: number, by: -1 | 1): Promise<void> {
    const next = [...order];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(index + by, 0, item);
    const before = order;
    setOrder(next);
    const ok = await run(
      () => reorderGalleryAction({ shopId, ids: next.map((p) => p.id) }),
      "Gallery order saved.",
    );
    if (!ok) setOrder(before);
  }

  const status = (purpose: CropPurpose): string | null =>
    working?.purpose === purpose ? PHASE_WORDS[working.phase] : null;

  return (
    <SettingsCard
      title="Photos"
      description="Your logo, a cover photo and up to 6 gallery photos. JPEG, PNG, WebP or HEIC, up to 8 MB each."
      testId="settings-photos"
    >
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFile}
        data-testid="settings-photo-input"
      />

      <div className="grid gap-5 sm:grid-cols-[auto_1fr]">
        <Slot
          label="Logo"
          url={logoUrl}
          shape="logo"
          status={status("logo")}
          busy={working !== null}
          monogram={shopName}
          onChange={() => {
            choose("logo");
          }}
          onRemove={() =>
            run(() => removeShopPhotoAction({ shopId, which: "logo" }), "Logo removed.")
          }
          testId="settings-logo"
        />
        <Slot
          label="Cover photo"
          url={coverUrl}
          shape="cover"
          status={status("cover")}
          busy={working !== null}
          onChange={() => {
            choose("cover");
          }}
          onRemove={() =>
            run(() => removeShopPhotoAction({ shopId, which: "cover" }), "Cover photo removed.")
          }
          testId="settings-cover"
        />
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-body font-semibold">Gallery</h3>
          <span className="text-small text-ink-2" data-testid="settings-gallery-count">
            {order.length} of {GALLERY_MAX} photos
          </span>
        </div>
        {order.length > 0 ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="settings-gallery">
            {order.map((p, i) => (
              <li key={p.id} className="flex flex-col gap-2" data-testid="settings-gallery-item">
                <Thumb url={p.url} shape="gallery" />
                <div className="flex justify-between">
                  <span className="flex">
                    <IconButton
                      icon={ArrowLeft}
                      label={`Move photo ${String(i + 1)} earlier`}
                      disabled={i === 0}
                      onClick={() => void move(i, -1)}
                    />
                    <IconButton
                      icon={ArrowRight}
                      label={`Move photo ${String(i + 1)} later`}
                      disabled={i === order.length - 1}
                      onClick={() => void move(i, 1)}
                    />
                  </span>
                  <IconButton
                    icon={Trash2}
                    label={`Remove photo ${String(i + 1)}`}
                    onClick={() =>
                      void run(
                        () => removeGalleryPhotoAction({ shopId, galleryId: p.id }),
                        "Photo removed.",
                      )
                    }
                    data-testid="settings-gallery-remove"
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="orbit"
            size={46}
            celebrate={false}
            icon={<Icon icon={ImagePlus} size={16} />}
            disabled={full || working !== null}
            onClick={() => {
              choose("gallery");
            }}
            data-testid="settings-gallery-add"
          >
            Add photo
          </Button>
          <span className="text-small text-ink-2" role="status">
            {status("gallery") ??
              (full ? "Your gallery is full. Remove a photo to add another." : "")}
          </span>
        </div>
        <p className="text-small text-ink-2">
          HEIC photos from an iPhone may skip the crop step in some browsers; we centre them for
          you.
        </p>
      </div>

      <Cropper
        file={file}
        purpose={target}
        onCancel={() => {
          setFile(null);
        }}
        onCropped={(blob) => void upload(blob, target)}
        onUndecodable={(f) => {
          setFile(null);
          // HEIC outside Safari: upload as it is; the image job decodes it and centre-crops to the slot's shape.
          const type = contentTypeOf(f);
          if (type && HEIC.has(type)) void upload(f, target);
          else toast(UNREADABLE, "error");
        }}
      />
    </SettingsCard>
  );
}

/** The widths a photo is shown at here: the browser fetches that size, not the largest file (DESIGN §12). */
type ThumbShape = "logo" | "cover" | "gallery";
const THUMB_SIZES: Readonly<Record<ThumbShape, string>> = {
  logo: "96px",
  cover: "(min-width: 512px) 448px, 100vw",
  gallery: "(min-width: 1024px) 180px, (min-width: 640px) 33vw, 50vw",
};

function Thumb({
  url,
  shape,
  monogram,
}: {
  url: string | null;
  shape: ThumbShape;
  /** The shop's name: an empty logo slot shows its monogram coin. */
  monogram?: string;
}): React.JSX.Element {
  const box =
    shape === "logo"
      ? "size-24 rounded-full"
      : shape === "cover"
        ? "aspect-video w-full max-w-md rounded-xl"
        : "aspect-[4/3] w-full rounded-xl";
  return (
    // No border around the monogram coin: inside a 1 px border the 96 px coin would lose its rim and shadow.
    <div
      className={`relative overflow-hidden ${url || !monogram ? "bg-surface-2 border-line border" : ""} ${box}`}
    >
      {url && monogram ? (
        <CoverPhoto
          src={url}
          size={96}
          className="size-full object-cover"
          fallback={<ShopCoin name={monogram} size={96} />}
        />
      ) : url ? (
        <ShopImage src={url} sizes={THUMB_SIZES[shape]} className="size-full object-cover" />
      ) : monogram ? (
        // DESIGN §6.4: no bare initials; the shop's metal monogram coin until a logo is uploaded.
        <span className="grid size-full place-items-center">
          <ShopCoin name={monogram} size={96} />
        </span>
      ) : null}
    </div>
  );
}

function Slot({
  label,
  url,
  shape,
  status,
  busy,
  monogram,
  onChange,
  onRemove,
  testId,
}: {
  label: string;
  url: string | null;
  shape: "logo" | "cover";
  status: string | null;
  busy: boolean;
  /** The shop's name: an empty logo slot shows its monogram coin. */
  monogram?: string;
  onChange: () => void;
  onRemove: () => Promise<boolean>;
  testId: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <h3 className="text-body font-semibold">{label}</h3>
      <Thumb url={url} shape={shape} {...(monogram ? { monogram } : {})} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size={46}
          celebrate={false}
          disabled={busy}
          onClick={onChange}
          aria-label={`${url ? "Change" : "Add"} ${label.toLowerCase()}`}
          data-testid={`${testId}-change`}
        >
          {url ? "Change" : "Add"}
        </Button>
        {url ? (
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            disabled={busy}
            icon={<Icon icon={Trash2} size={16} />}
            onClick={onRemove}
            aria-label={`Remove ${label.toLowerCase()}`}
            data-testid={`${testId}-remove`}
          >
            Remove
          </Button>
        ) : null}
        {status ? (
          <span role="status" className="text-small text-ink-2">
            {status}
          </span>
        ) : null}
      </div>
    </div>
  );
}
