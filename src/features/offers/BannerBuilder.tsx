"use client";

import { Check, ImagePlus, Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { TextArea, TextField } from "@/components/ui/TextField";
import { Cropper } from "@/features/settings/Cropper";
import { precheck, uploadImage, type UploadPhase } from "@/features/uploads/upload-client";
import type { BannerTemplateTexts } from "@/lib/content-settings";
import { cx } from "@/lib/cx";
import { BANNER_LIMITS } from "@/lib/offers/banner-spec-base";
import { BANNER_TEMPLATES, bannerTemplate } from "@/lib/offers/banner-templates";
import { UPLOAD_CONTENT_TYPES } from "@/lib/uploads";
import {
  type BannerImage,
  type BannerSpecDraft,
  counter,
  type FieldErrors,
  withTemplate,
} from "./editor-model";
import { templateArtUri } from "./use-banner-image";

const ACCEPT = [...UPLOAD_CONTENT_TYPES, ".heic", ".heif"].join(",");
const PHASE_WORDS: Readonly<Record<UploadPhase, string>> = {
  preparing: "Getting ready…",
  uploading: "Uploading…",
  processing: "Processing…",
};
const UNREADABLE = "We couldn't open that picture. Choose another one.";

/** Arrow keys move and choose in a radio group, as in the liquid choice (which can't hold pictures). */
function radioKeys(e: React.KeyboardEvent<HTMLElement>): void {
  const next = e.key === "ArrowRight" || e.key === "ArrowDown";
  if (!next && e.key !== "ArrowLeft" && e.key !== "ArrowUp") return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
  const from = radios.findIndex((r) => r === document.activeElement);
  if (from < 0) return;
  e.preventDefault();
  const to = radios[(from + (next ? 1 : -1) + radios.length) % radios.length];
  to?.focus();
  to?.click();
}

/**
 * The banner builder (P3-04 plan §4–5, screen 17 "Offer banner"): six gold templates or the shop's own picture
 * (cropped to 16:9 in the browser, then the P2-05 pipeline). A template takes a headline (prefilled from the
 * title), an optional subtext, a style, a position and one of the template's own colours; the preview shows the
 * exact image the server will render. A refused upload keeps every field of the form and says why on the tile.
 * Each template's tile name and suggested headline (the field's placeholder, never drawn unless typed) come from the
 * admin's `banner_template_texts` setting (P4-09).
 */
export function BannerBuilder({
  shopId,
  templateTexts,
  mode,
  spec,
  upload,
  errors,
  errorKey,
  onMode,
  onSpec,
  onHeadline,
  onUpload,
  onBusy,
}: {
  shopId: string;
  templateTexts: BannerTemplateTexts;
  mode: "template" | "upload";
  spec: BannerSpecDraft;
  upload: BannerImage | null;
  errors: FieldErrors;
  errorKey: number;
  onMode: (mode: "template" | "upload") => void;
  onSpec: (spec: BannerSpecDraft) => void;
  /** The headline typed by hand (it stops following the title). */
  onHeadline: (headline: string) => void;
  onUpload: (image: BannerImage) => void;
  onBusy: (busy: boolean) => void;
}): React.JSX.Element {
  const template = bannerTemplate(spec.template);
  const colourLabel = useId();
  const tilesLabel = useId();
  return (
    <div className="flex flex-col gap-4" data-testid="banner-builder">
      <div className="flex flex-col gap-2">
        <span id={tilesLabel} className="text-body font-semibold">
          Banner templates
        </span>
        <div
          role="radiogroup"
          aria-labelledby={tilesLabel}
          onKeyDown={radioKeys}
          className="grid grid-cols-2 gap-2 sm:grid-cols-3"
        >
          {BANNER_TEMPLATES.map((t, i) => {
            const on = mode === "template" && spec.template === t.id;
            const tabStop = mode === "template" ? on : i === 0;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={tabStop ? 0 : -1}
                aria-label={templateTexts[t.id].name}
                onClick={() => {
                  onMode("template");
                  onSpec(withTemplate(spec, t.id));
                }}
                className={cx(
                  "hit-44 border-line duration-quiet relative aspect-video overflow-hidden rounded-xl border-2 transition-[border-color,box-shadow]",
                  on
                    ? "border-gold shadow-[0_0_0_3px_var(--color-champagne)]"
                    : "hover:border-gold-light",
                )}
                data-testid="banner-template"
                data-template={t.id}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={templateArtUri(t.id)} alt="" className="size-full object-cover" />
                {on ? (
                  <span className="bg-gold text-ink absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full">
                    <Icon icon={Check} size={14} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <OwnBanner
        shopId={shopId}
        selected={mode === "upload"}
        upload={upload}
        error={errors["bannerUploadId"]}
        onChoose={() => {
          onMode("upload");
        }}
        onUpload={(img) => {
          onUpload(img);
          onMode("upload");
        }}
        onBusy={onBusy}
      />
      {mode === "template" ? (
        <div className="flex flex-col gap-4" data-testid="banner-overlay">
          <span className="text-body font-semibold">Text on the banner</span>
          <TextField
            label="Headline"
            value={spec.headline}
            placeholder={templateTexts[spec.template].headline}
            maxLength={BANNER_LIMITS.headline * 2}
            onChange={(e) => {
              onHeadline(e.target.value);
            }}
            hint={counter(spec.headline, BANNER_LIMITS.headline)}
            error={errors["headline"]}
            errorKey={errorKey}
            data-testid="banner-headline"
          />
          <TextArea
            label="Subtext (optional)"
            rows={2}
            value={spec.subtext}
            maxLength={BANNER_LIMITS.subtext * 2}
            onChange={(e) => {
              onSpec({ ...spec, subtext: e.target.value });
            }}
            hint={counter(spec.subtext, BANNER_LIMITS.subtext)}
            error={errors["subtext"]}
            errorKey={errorKey}
            data-testid="banner-subtext"
          />
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <span className="text-small font-semibold">Text style</span>
              <SegmentedControl
                label="Text style"
                options={[
                  { value: "display", label: "Classic" },
                  { value: "headline", label: "Bold" },
                ]}
                value={spec.style}
                onChange={(style) => {
                  onSpec({ ...spec, style });
                }}
              />
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-small font-semibold">Text position</span>
              <SegmentedControl
                label="Text position"
                options={[
                  { value: "left", label: "Left" },
                  { value: "center", label: "Centre" },
                  { value: "right", label: "Right" },
                ]}
                value={spec.align}
                onChange={(align) => {
                  onSpec({ ...spec, align });
                }}
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <span id={colourLabel} className="text-small font-semibold">
              Text colour
            </span>
            <div
              role="radiogroup"
              aria-labelledby={colourLabel}
              aria-describedby={errors["colour"] ? `${colourLabel}-error` : undefined}
              aria-invalid={errors["colour"] ? true : undefined}
              onKeyDown={radioKeys}
              className="flex flex-wrap gap-3"
            >
              {template.colours.map((c) => {
                const on = spec.colour === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    aria-label={c.label}
                    title={c.label}
                    onClick={() => {
                      onSpec({ ...spec, colour: c.id });
                    }}
                    className={cx(
                      "hit-44 border-line duration-quiet grid size-9 place-items-center rounded-full border-2 transition-shadow",
                      on && "border-gold shadow-[0_0_0_3px_var(--color-champagne)]",
                    )}
                    // The template's own colour (each checked at 4.5:1 on its text zone).
                    style={{ background: c.hex }}
                    data-testid="banner-colour"
                  >
                    {on ? (
                      <span className="bg-gold text-ink grid size-5 place-items-center rounded-full">
                        <Icon icon={Check} size={14} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {errors["colour"] ? (
              <p id={`${colourLabel}-error`} role="alert" className="text-small text-danger">
                {errors["colour"]}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OwnBanner({
  shopId,
  selected,
  upload,
  error,
  onChoose,
  onUpload,
  onBusy,
}: {
  shopId: string;
  selected: boolean;
  upload: BannerImage | null;
  error: string | undefined;
  onChoose: () => void;
  onUpload: (img: BannerImage) => void;
  onBusy: (busy: boolean) => void;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<UploadPhase | null>(null);
  const [message, setMessage] = useState<string | null>(null);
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

  async function send(blob: Blob): Promise<void> {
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
        purpose: "offer_banner",
        file: blob,
        signal: ctl.signal,
        onPhase: setPhase,
      });
      if (out.ok && out.previewUrl) onUpload({ uploadId: out.uploadId, url: out.previewUrl });
      else setMessage(out.ok ? UNREADABLE : out.message);
    } catch {
      // Aborted: the page is going away or a newer picture replaced this one.
    } finally {
      if (abort.current === ctl) {
        abort.current = null;
        setPhase(null);
        onBusy(false);
      }
    }
  }

  const errorId = useId();
  const shown = message ?? (selected ? error : undefined);
  return (
    <div
      className={cx(
        "flex flex-col gap-3 rounded-2xl border-2 border-dashed p-4",
        selected ? "border-gold bg-champagne/40" : "border-line",
      )}
      data-testid="banner-upload"
    >
      <div className="flex flex-col items-center gap-1 text-center">
        <Icon icon={Upload} size={20} className="text-gold-deep" />
        <span className="text-body font-semibold">Upload your own banner</span>
        <span className="text-small text-ink-2">
          JPEG, PNG, WebP or HEIC, up to 8 MB. You&apos;ll crop it to 16:9.
        </span>
      </div>
      {upload ? (
        <button
          type="button"
          onClick={onChoose}
          aria-pressed={selected}
          className={cx(
            "border-line mx-auto aspect-video w-full max-w-xs overflow-hidden rounded-xl border-2",
            selected && "border-gold",
          )}
          aria-label="Use your uploaded banner"
        >
          {upload.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={upload.url}
              alt=""
              className="size-full object-contain"
              data-testid="banner-upload-img"
            />
          ) : null}
        </button>
      ) : null}
      <div className="flex justify-center">
        <Button
          type="button"
          variant="orbit"
          size={46}
          celebrate={false}
          icon={<Icon icon={ImagePlus} size={16} />}
          loading={phase !== null}
          disabled={phase !== null}
          onClick={() => input.current?.click()}
          aria-describedby={shown ? errorId : undefined}
          data-testid="banner-upload-choose"
        >
          {phase ? PHASE_WORDS[phase] : upload ? "Choose another picture" : "Choose a picture"}
        </Button>
      </div>
      {shown ? (
        <p
          id={errorId}
          role="alert"
          className="text-small text-danger text-center"
          data-testid="banner-upload-error"
        >
          {shown}
        </p>
      ) : null}
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFile}
        data-testid="banner-upload-input"
      />
      <Cropper
        file={file}
        purpose="offer_banner"
        onCancel={() => {
          setFile(null);
        }}
        onCropped={(blob) => void send(blob)}
        onUndecodable={(f) => void send(f)}
      />
    </div>
  );
}
