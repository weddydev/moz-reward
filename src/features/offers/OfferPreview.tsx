"use client";

import { CalendarDays, ChevronLeft, ChevronRight, Info, QrCode, Users } from "lucide-react";
import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { SegmentedControl } from "@/components/ui/SegmentedControl";

export type PreviewData = {
  shopName: string;
  title: string;
  description: string;
  /** The validity line ("Until 12 Nov 2026, 23:59"). */
  when: string;
  /** Who can claim it ("Everyone", "Members", a segment). */
  audience: string;
  ageRestricted: boolean;
  dailyDrop: boolean;
  hasTerms: boolean;
  /** The banner as an `<img>` source (the live SVG, or the uploaded picture), or null for none yet. */
  bannerSrc: string | null;
};

type View = "card" | "detail";

/**
 * The builder's live phone preview (P3-04 plan §4–5, screen 17 "Live preview"): the offer as a customer sees it,
 * as a card in the feed or opened. The banner is always whole at 16:9 (every surface shows it uncropped). Purely
 * visual: nothing in it is a control but the view switch.
 */
export function OfferPreview({ data }: { data: PreviewData }): React.JSX.Element {
  const [view, setView] = useState<View>("detail");
  return (
    <div className="flex flex-col items-center gap-4" data-testid="offer-preview">
      <SegmentedControl
        label="Preview as"
        options={[
          { value: "card", label: "Card" },
          { value: "detail", label: "Detail" },
        ]}
        value={view}
        onChange={setView}
      />
      <div
        className="border-ink bg-ink w-full max-w-[300px] rounded-[44px] border-[10px] shadow-xl"
        aria-label={view === "card" ? "Preview: offer card" : "Preview: offer page"}
        role="img"
      >
        <div className="bg-surface flex h-[560px] flex-col overflow-hidden rounded-[34px]">
          <div className="text-ink flex items-center justify-between px-6 pt-3 text-[11px] font-semibold">
            <span>9:41</span>
            <span className="bg-ink h-5 w-20 rounded-full" />
            <span aria-hidden="true">•••</span>
          </div>
          <div className="text-ink flex items-center gap-2 px-4 py-3">
            <Icon icon={ChevronLeft} size={16} />
            <span className="font-display text-body truncate font-semibold">
              {view === "card" ? "Offers" : data.shopName || "Your shop"}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 pb-4">
            {view === "card" ? <CardView data={data} /> : <DetailView data={data} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Banner({ src, rounded }: { src: string | null; rounded: string }): React.JSX.Element {
  return (
    <span
      className={`bg-surface-2 border-line block aspect-video w-full shrink-0 overflow-hidden border ${rounded}`}
    >
      {src ? (
        // The live SVG (a data URI) or a CDN variant: shown whole, never cropped.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          className="size-full object-contain"
          data-testid="offer-preview-banner"
        />
      ) : null}
    </span>
  );
}

const placeholder = (s: string, fallback: string): string => s.trim() || fallback;

function Tags({ data }: { data: PreviewData }): React.JSX.Element | null {
  if (!data.dailyDrop && !data.ageRestricted) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {data.dailyDrop ? (
        <span className="bg-champagne text-ink rounded-full px-2 py-0.5 text-[11px] font-semibold">
          Daily Drop
        </span>
      ) : null}
      {data.ageRestricted ? (
        <span className="bg-ink text-surface rounded-full px-2 py-0.5 text-[11px] font-semibold">
          18+
        </span>
      ) : null}
    </span>
  );
}

function CardView({ data }: { data: PreviewData }): React.JSX.Element {
  return (
    <div className="bg-surface-2 border-line flex flex-col overflow-hidden rounded-2xl border">
      <Banner src={data.bannerSrc} rounded="rounded-none border-0" />
      <div className="flex flex-col gap-1 p-3">
        <Tags data={data} />
        <span className="text-body line-clamp-2 font-semibold">
          {placeholder(data.title, "Your offer's title")}
        </span>
        <span className="text-small text-ink-2 truncate">{data.shopName || "Your shop"}</span>
        <span className="text-small text-ink-2 truncate">{data.when}</span>
      </div>
    </div>
  );
}

function DetailView({ data }: { data: PreviewData }): React.JSX.Element {
  return (
    <>
      <Banner src={data.bannerSrc} rounded="rounded-2xl" />
      <Tags data={data} />
      <span className="font-display text-h3 line-clamp-2 leading-tight">
        {placeholder(data.title, "Your offer's title")}
      </span>
      <span className="text-small text-ink-2 line-clamp-4 break-words">
        {placeholder(data.description, "What customers get, in a sentence or two.")}
      </span>
      <span className="border-line flex flex-col gap-2 border-t pt-2">
        <span className="text-small flex items-center gap-2">
          <Icon icon={CalendarDays} size={14} className="text-gold-deep shrink-0" />
          <span className="truncate">{data.when}</span>
        </span>
        <span className="text-small flex items-center gap-2">
          <Icon icon={Users} size={14} className="text-gold-deep shrink-0" />
          <span className="truncate">For: {data.audience}</span>
        </span>
        {data.hasTerms ? (
          <span className="text-small flex items-center gap-2">
            <Icon icon={Info} size={14} className="text-gold-deep shrink-0" />
            <span className="flex-1">Terms &amp; conditions</span>
            <Icon icon={ChevronRight} size={14} />
          </span>
        ) : null}
      </span>
      <span className="m-btn m-btn-molten mt-auto w-full" aria-hidden="true">
        <span className="m-txt">
          <Icon icon={QrCode} size={16} />
          Claim offer
        </span>
      </span>
    </>
  );
}
