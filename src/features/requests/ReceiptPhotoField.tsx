"use client";

import { Camera, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { precheck, uploadImage } from "@/features/uploads/upload-client";
import { UPLOAD_CONTENT_TYPES } from "@/lib/uploads";

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".heic", ".heif"].join(",");

/** What the approve form needs: the upload to claim (or none) and whether one is still on its way. */
export type ReceiptPhotoState = { uploadId: string | null; busy: boolean };

type Phase =
  | { kind: "empty" }
  | { kind: "uploading"; preview: string }
  | { kind: "ready"; preview: string; uploadId: string }
  | { kind: "failed"; message: string };

/**
 * C-96 (P1-12 design check, P2-05 pipeline): an optional photo of the paper receipt on the approve form. The file
 * goes through the hardened upload pipeline as a private `receipt` image (presigned PUT, submitted, processed by
 * the image job) and the form sends only the upload's id: the server claims it for this approval, in the same
 * transaction, if this shop's team made it and no other receipt uses it. The form doesn't wait for processing
 * (`waitForReady: false`); it waits only for the upload itself, so Approve is held while one is on its way.
 */
export function ReceiptPhotoField({
  shopId,
  onChange,
}: {
  shopId: string;
  onChange: (state: ReceiptPhotoState) => void;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const abort = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "empty" });
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });

  const preview = phase.kind === "uploading" || phase.kind === "ready" ? phase.preview : null;
  useEffect(() => {
    if (!preview) return;
    return () => {
      URL.revokeObjectURL(preview);
    };
  }, [preview]);
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );
  useEffect(() => {
    report.current({
      uploadId: phase.kind === "ready" ? phase.uploadId : null,
      busy: phase.kind === "uploading",
    });
  }, [phase]);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = ""; // choosing the same photo again still fires
    if (!file) return;
    const refused = precheck(file);
    if (refused) {
      setPhase({ kind: "failed", message: refused });
      return;
    }
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    const shown = URL.createObjectURL(file);
    setPhase({ kind: "uploading", preview: shown });
    try {
      const out = await uploadImage({
        shopId,
        purpose: "receipt",
        file,
        signal: ctl.signal,
        waitForReady: false,
      });
      if (abort.current !== ctl) return;
      setPhase(
        out.ok
          ? { kind: "ready", preview: shown, uploadId: out.uploadId }
          : { kind: "failed", message: out.message },
      );
    } catch {
      // Only an abort rejects (removed, replaced by another photo, or the form closed): nothing to show.
    } finally {
      if (abort.current === ctl) abort.current = null;
    }
  }

  function remove(): void {
    abort.current?.abort();
    abort.current = null;
    setPhase({ kind: "empty" });
  }

  return (
    <div className="flex flex-col gap-2" data-testid="receipt-photo">
      <p className="text-small font-semibold">
        Receipt photo <span className="text-ink-2 font-normal">(optional)</span>
      </p>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          void onFile(e);
        }}
        data-testid="receipt-photo-input"
      />
      {preview ? (
        <div className="flex items-center gap-3">
          <div className="bg-surface-2 border-line size-16 shrink-0 overflow-hidden rounded-md border">
            {/* A local object URL of the photo just taken, never an optimisable asset. HEIC may not decode here. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={preview}
              alt=""
              className="size-full object-cover"
              onError={(ev) => {
                ev.currentTarget.style.visibility = "hidden";
              }}
            />
          </div>
          <span role="status" className="text-small text-ink-2 min-w-0 flex-1">
            {phase.kind === "uploading" ? "Uploading…" : "Photo added."}
          </span>
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            icon={<Icon icon={Trash2} size={16} />}
            onClick={remove}
            aria-label="Remove the receipt photo"
            data-testid="receipt-photo-remove"
          >
            Remove
          </Button>
        </div>
      ) : (
        <div>
          <Button
            variant="orbit"
            size={46}
            celebrate={false}
            icon={<Icon icon={Camera} size={16} />}
            onClick={() => input.current?.click()}
            aria-describedby={phase.kind === "failed" ? errorId : undefined}
            data-testid="receipt-photo-add"
          >
            Add receipt photo
          </Button>
        </div>
      )}
      {phase.kind === "failed" ? (
        <p
          id={errorId}
          role="alert"
          className="text-small text-danger"
          data-testid="receipt-photo-error"
        >
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
