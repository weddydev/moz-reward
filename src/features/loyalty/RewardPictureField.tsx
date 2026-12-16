"use client";

import { ImagePlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { joinIds } from "@/components/ui/field";
import { Icon } from "@/components/ui/Icon";
import { Cropper } from "@/features/settings/Cropper";
import {
  contentTypeOf,
  precheck,
  uploadImage,
  type UploadPhase,
} from "@/features/uploads/upload-client";
import { UPLOAD_CONTENT_TYPES } from "@/lib/uploads";

export type RewardPicture = { uploadId: string; url: string };

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".heic", ".heif"].join(",");
const PHASE_WORDS: Readonly<Record<UploadPhase, string>> = {
  preparing: "Getting ready…",
  uploading: "Uploading…",
  processing: "Processing…",
};
const UNREADABLE = "We couldn't open that photo. Choose another one.";
const HEIC = new Set(["image/heic", "image/heif"]);

/**
 * C-61 (PRODUCT §6 "main_reward: text + optional image"): the main reward's picture. A chosen photo is cropped
 * square, uploaded and processed (P2-05 pipeline, purpose `reward`); it joins the form's draft and only goes to
 * members with the next save, as a rewards change (14 days' notice). Removing it is part of the draft too.
 */
export function RewardPictureField({
  shopId,
  value,
  onChange,
  onBusy,
  error,
}: {
  shopId: string;
  value: RewardPicture | null;
  onChange: (next: RewardPicture | null) => void;
  /** True while a photo uploads (the form doesn't save a half-finished picture). */
  onBusy: (busy: boolean) => void;
  error?: string | undefined;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<UploadPhase | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const labelId = useId();
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  function onFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const f = e.target.files?.[0];
    e.target.value = ""; // choosing the same file again still fires
    if (!f) return;
    const refused = precheck(f);
    setMessage(refused);
    if (!refused) setFile(f);
  }

  async function upload(blob: Blob): Promise<void> {
    setFile(null);
    setMessage(null);
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase("preparing");
    onBusy(true);
    try {
      const out = await uploadImage({
        shopId,
        purpose: "reward",
        file: blob,
        signal: ctl.signal,
        onPhase: setPhase,
      });
      if (out.ok && out.previewUrl) onChange({ uploadId: out.uploadId, url: out.previewUrl });
      else setMessage(out.ok ? UNREADABLE : out.message);
    } catch {
      // Aborted: the page is going away or a newer photo replaced this one.
    } finally {
      if (abort.current === ctl) {
        abort.current = null;
        setPhase(null);
        onBusy(false);
      }
    }
  }

  const shown = error ?? message;
  return (
    <div className="flex flex-col gap-2" data-testid="loyalty-reward-picture">
      <span id={labelId} className="text-body font-semibold">
        Main reward picture <span className="text-ink-2 font-normal">(optional)</span>
      </span>
      <div className="flex flex-wrap items-center gap-4">
        <div className="bg-surface-2 border-line size-24 shrink-0 overflow-hidden rounded-xl border">
          {value ? (
            // Already a sized variant on the CDN (ARCHITECTURE §8).
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={value.url}
              alt="Main reward picture"
              decoding="async"
              className="size-full object-cover"
              data-testid="loyalty-reward-picture-img"
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="orbit"
            size={46}
            celebrate={false}
            icon={<Icon icon={ImagePlus} size={16} />}
            disabled={phase !== null}
            aria-describedby={joinIds(labelId, shown && `${labelId}-error`)}
            onClick={() => input.current?.click()}
            data-testid="loyalty-reward-picture-choose"
          >
            {value ? "Change picture" : "Add picture"}
          </Button>
          {value ? (
            <Button
              type="button"
              variant="ghost"
              disabled={phase !== null}
              onClick={() => {
                onChange(null);
              }}
              data-testid="loyalty-reward-picture-remove"
            >
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFile}
        data-testid="loyalty-reward-picture-input"
      />
      <p className="text-small text-ink-2" role="status">
        {phase
          ? PHASE_WORDS[phase]
          : "Square, JPEG, PNG, WebP or HEIC up to 8 MB. Members see it after the notice period."}
      </p>
      {shown ? (
        <p id={`${labelId}-error`} role="alert" className="text-small text-danger">
          {shown}
        </p>
      ) : null}
      <Cropper
        file={file}
        purpose="reward"
        onCancel={() => {
          setFile(null);
        }}
        onCropped={(blob) => void upload(blob)}
        onUndecodable={(f) => {
          setFile(null);
          // HEIC outside Safari: upload as it is; the image job decodes it and centre-crops it square.
          const type = contentTypeOf(f);
          if (type && HEIC.has(type)) void upload(f);
          else setMessage(UNREADABLE);
        }}
      />
    </div>
  );
}
