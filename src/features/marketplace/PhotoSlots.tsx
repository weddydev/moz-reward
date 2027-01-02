"use client";

import { ArrowLeft, ImagePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Spinner";
import { precheck, type UploadPhase, uploadListingPhoto } from "@/features/uploads/upload-client";
import { joinIds } from "@/lib/join-ids";
import { LISTING_PHOTOS_MAX } from "@/lib/marketplace/listing-fields";
import { reducedMotionNow } from "@/lib/motion/anim";
import { UPLOAD_CONTENT_TYPES } from "@/lib/uploads";
import type { SellPhoto } from "./sell-model";
import "./market.css";

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".heic", ".heif"].join(",");
const PHASE_WORDS: Readonly<Record<UploadPhase, string>> = {
  preparing: "Getting ready…",
  uploading: "Uploading…",
  processing: "Processing…",
};

type Pending = { key: number; phase: UploadPhase };

/**
 * The sell form's photo slots (screen 11, PRODUCT §13: up to 5; the first is the main photo). Each chosen photo goes
 * through the P2-05 pipeline as a `listing` upload (re-encoded, EXIF and GPS stripped, private until the listing is
 * live) and shows from the owner's streamed preview once ready. A photo moves one place earlier with its arrow (the
 * second one's makes it the main photo; no drag: one tap, and it works with a keyboard and a screen reader), and
 * comes off with ×. While one uploads the
 * form can't be published (`onBusy`), so a half-finished photo is never sent.
 */
export function PhotoSlots({
  photos,
  onAdd,
  onChange,
  onBusy,
  error,
}: {
  photos: readonly SellPhoto[];
  /** A photo that finished processing (appended by the form's own state update, so two finishing together both stay). */
  onAdd: (photo: SellPhoto) => void;
  onChange: (next: SellPhoto[]) => void;
  onBusy: (busy: boolean) => void;
  error?: string | undefined;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const aborts = useRef(new Set<AbortController>());
  const keys = useRef(0);
  const [pending, setPending] = useState<Pending[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const labelId = useId();
  const room = LISTING_PHOTOS_MAX - photos.length - pending.length;

  useEffect(() => {
    onBusy(pending.length > 0);
  }, [pending.length, onBusy]);
  useEffect(() => {
    const running = aborts.current;
    return () => {
      for (const a of running) a.abort();
    };
  }, []);

  async function upload(file: File): Promise<void> {
    const key = ++keys.current;
    const ctl = new AbortController();
    aborts.current.add(ctl);
    setPending((p) => [...p, { key, phase: "preparing" }]);
    try {
      const out = await uploadListingPhoto({
        file,
        signal: ctl.signal,
        onPhase: (phase) => {
          setPending((p) => p.map((x) => (x.key === key ? { ...x, phase } : x)));
        },
      });
      if (out.ok && out.previewUrl) {
        onAdd({ uploadId: out.uploadId, url: out.previewUrl });
        setSaid("Photo added.");
      } else setMessage(out.ok ? "We couldn't use that photo. Choose another one." : out.message);
    } catch {
      // Aborted: the page is going away.
    } finally {
      aborts.current.delete(ctl);
      setPending((p) => p.filter((x) => x.key !== key));
    }
  }

  function onFiles(e: React.ChangeEvent<HTMLInputElement>): void {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // choosing the same file again still fires
    setMessage(null);
    if (files.length > room)
      setMessage(`You can add ${String(room)} more photo${room === 1 ? "" : "s"}.`);
    for (const f of files.slice(0, Math.max(0, room))) {
      const refused = precheck(f);
      if (refused) setMessage(refused);
      else void upload(f);
    }
  }

  function move(i: number, by: -1): void {
    const j = i + by;
    if (j < 0 || j >= photos.length) return;
    const next = [...photos];
    const [p] = next.splice(i, 1);
    if (!p) return;
    next.splice(j, 0, p);
    onChange(next);
    setSaid(j === 0 ? "Now the main photo." : `Moved to place ${String(j + 1)}.`);
  }

  function remove(i: number): void {
    onChange(photos.filter((_, k) => k !== i));
    setSaid(`Photo ${String(i + 1)} removed.`);
  }

  const shown = error ?? message;
  // P4-02: a refusal (the daily photo limit, a bad file) is brought into view, clear of the phone's floating nav.
  const alertRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!shown) return;
    alertRef.current?.scrollIntoView({
      block: "center",
      behavior: reducedMotionNow() ? "auto" : "smooth",
    });
  }, [shown]);
  return (
    <fieldset
      className="flex flex-col gap-2"
      data-testid="sell-photos"
      aria-describedby={joinIds(labelId, shown && `${labelId}-error`)}
    >
      <legend className="text-body font-semibold">
        Photos ({String(photos.length)} of {String(LISTING_PHOTOS_MAX)})
      </legend>
      <p id={labelId} className="text-small text-ink-2">
        Add up to {String(LISTING_PHOTOS_MAX)} photos. The first one is your main photo.
      </p>
      <ul className="m-sell-slots">
        {photos.map((p, i) => (
          <li key={p.uploadId} className="m-sell-slot" data-testid="sell-photo">
            {/* The owner's own streamed preview (same origin, private until the listing is live). */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={`Photo ${String(i + 1)}`} decoding="async" />
            {i === 0 ? <span className="m-sell-main">Main</span> : null}
            <span className="m-sell-tools">
              {i > 0 ? (
                <button
                  type="button"
                  className="m-sell-tool"
                  onClick={() => {
                    move(i, -1);
                  }}
                  aria-label={
                    i === 1 ? "Make photo 2 the main photo" : `Move photo ${String(i + 1)} earlier`
                  }
                  data-testid="sell-photo-earlier"
                >
                  <Icon icon={ArrowLeft} size={16} />
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="m-sell-tool"
                onClick={() => {
                  remove(i);
                }}
                aria-label={`Remove photo ${String(i + 1)}`}
                data-testid="sell-photo-remove"
              >
                <Icon icon={X} size={16} />
              </button>
            </span>
          </li>
        ))}
        {pending.map((p) => (
          <li
            key={`p${String(p.key)}`}
            className="m-sell-slot m-sell-wait"
            data-testid="sell-photo-pending"
          >
            <Spinner size={20} />
            <span className="text-small">{PHASE_WORDS[p.phase]}</span>
          </li>
        ))}
        {room > 0 ? (
          <li className="m-sell-slot m-sell-add-slot">
            <button
              type="button"
              className="m-sell-add"
              onClick={() => input.current?.click()}
              aria-describedby={shown ? `${labelId}-error` : undefined}
              data-testid="sell-photo-add"
            >
              <Icon icon={ImagePlus} size={24} />
              <span className="text-small font-semibold">Add photo</span>
            </button>
          </li>
        ) : null}
      </ul>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFiles}
        data-testid="sell-photo-input"
      />
      <p className="sr-only" role="status">
        {pending.length > 0 ? "Uploading a photo…" : said}
      </p>
      {shown ? (
        <p
          ref={alertRef}
          id={`${labelId}-error`}
          role="alert"
          className="text-small text-danger"
          data-testid="sell-photo-error"
        >
          {shown}
        </p>
      ) : null}
    </fieldset>
  );
}
