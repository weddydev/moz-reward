"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { YearMonth } from "@/lib/age";
import type { FeedbackChip } from "@/lib/feedback";
import type { ReviewShop } from "./ReviewSheet";

const loadSheet = () => import("./ReviewSheet");
const ReviewSheet = lazy(loadSheet);

const RATE_EVENT = "moz:rate-visit";

/** This page's address with `?rate=` (`1`: the landing's "rate" link, PRODUCT §7; a receipt id: that receipt's sheet,
 * P3 close review M2) or without it (`null`). */
function rateUrl(rate: string | null): string {
  const url = new URL(window.location.href);
  if (rate) url.searchParams.set("rate", rate);
  else url.searchParams.delete("rate");
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Marks the sheet's own entry, so a refresh on it doesn't add a second one (Next.js keeps it at hydration). */
const SHEET_STATE = { mozRateSheet: true };
const onSheetEntry = (): boolean =>
  (window.history.state as { mozRateSheet?: unknown } | null)?.mozRateSheet === true;

/** Gives the opening sheet its own history entry, once (`entry`: it has one). */
function pushEntry(entry: React.RefObject<boolean>, receiptId: string | null): void {
  if (entry.current) return;
  entry.current = true;
  window.history.pushState(SHEET_STATE, "", rateUrl(receiptId ?? "1"));
}

/** Opens the page's review sheet for a receipt (`RateVisit` listens). */
export function rateReceipt(receiptId: string): void {
  window.dispatchEvent(new CustomEvent(RATE_EVENT, { detail: receiptId }));
}

/**
 * The shop page's "Rate your visit" row with its sheet (P3-01). `autoOpen`: arrived with `?rate=` (the landing's
 * link, or a refresh on an open sheet); `autoReceiptId`: the receipt it named, checked by the page (`rateFromQuery`).
 */
export function RateVisit({
  shop,
  chipList,
  userId,
  aiHelp,
  askAge = null,
  autoOpen,
  autoReceiptId = null,
  trigger = "card",
  visitorSignIn = null,
}: {
  shop: ReviewShop;
  /** The active review chips (P4-09), read by the server page. */
  chipList: readonly FeedbackChip[];
  /** null: a signed-out visitor on the shop's landing page (fix-qa-1212 Visitor 1). */
  userId: string | null;
  aiHelp: boolean;
  /** Review help is on and only the 18+ answer is missing: this month in London, for the question. */
  askAge?: YearMonth | null;
  autoOpen: boolean;
  autoReceiptId?: string | null;
  /** "button": just the Rate your visit button (the landing page's action stack); "card": the shop page's card. */
  trigger?: "card" | "button";
  /** A visitor's sign-in link, for "Send to the shop privately" and review help. */
  visitorSignIn?: string | null;
}): React.JSX.Element {
  // `run` counts the openings: each one is a fresh sheet.
  const [visit, setVisit] = useState({
    run: autoOpen ? 1 : 0,
    receiptId: autoOpen ? autoReceiptId : null,
    open: autoOpen,
  });
  /** The opening whose age question was refused: its message stays, and later openings don't ask again. */
  const [refusedRun, setRefusedRun] = useState<number | null>(null);
  /**
   * The open sheet has its own history entry, so Back closes it instead of leaving the page (P3-14, FOLLOWUPS #185).
   * Its address carries `?rate=1`, or `?rate=<receipt>` when opened from a receipt, so a refresh reopens it (with its
   * draft, #184; P3 close review M2).
   */
  const entry = useRef(false);

  useEffect(() => {
    let arrive: number | undefined;
    let tidy: number | undefined;
    if (autoOpen && !entry.current) {
      entry.current = true;
      // Arrived open: the page itself stays behind the sheet's entry, unless this is a refresh on that entry. A tick
      // later: Next.js patches history in its own effect, after this one, and entries written before it would miss
      // the router's state (and the router the address).
      arrive = window.setTimeout(() => {
        arrive = undefined;
        if (onSheetEntry()) return;
        window.history.replaceState(null, "", rateUrl(null));
        window.history.pushState(SHEET_STATE, "", rateUrl(autoReceiptId ?? "1"));
      });
    } else if (!autoOpen) {
      // A `?rate=` the page didn't honour (a receipt that isn't the caller's here, or no longer listed): the address
      // drops it and the entry loses the sheet's mark, so it isn't left looking like an open sheet's (P3 close review
      // M2). A tick later, as above.
      tidy = window.setTimeout(() => {
        // Opened in the meantime: that entry is the sheet's own.
        if (entry.current) return;
        if (onSheetEntry() || new URL(window.location.href).searchParams.has("rate"))
          window.history.replaceState(null, "", rateUrl(null));
      });
    }
    const onRate = (e: Event): void => {
      const receiptId = (e as CustomEvent<string>).detail;
      setVisit((v) => ({ run: v.run + 1, receiptId, open: true }));
      pushEntry(entry, receiptId);
    };
    const onPop = (): void => {
      if (!entry.current) return;
      entry.current = false;
      setVisit((v) => ({ ...v, open: false }));
    };
    window.addEventListener(RATE_EVENT, onRate);
    window.addEventListener("popstate", onPop);
    return () => {
      window.clearTimeout(tidy);
      if (arrive !== undefined) {
        window.clearTimeout(arrive);
        entry.current = false;
      }
      window.removeEventListener(RATE_EVENT, onRate);
      window.removeEventListener("popstate", onPop);
    };
  }, [autoOpen, autoReceiptId]);

  const button = (
    <Button
      variant="orbit"
      block
      onPointerDown={() => {
        void loadSheet();
      }}
      onClick={() => {
        setVisit((v) => ({ run: v.run + 1, receiptId: null, open: true }));
        pushEntry(entry, null);
      }}
      data-testid={trigger === "button" ? "landing-rate" : undefined}
    >
      Rate your visit
    </Button>
  );
  const sheet =
    visit.run > 0 ? (
      <Suspense fallback={null}>
        <ReviewSheet
          key={visit.run}
          shop={shop}
          chipList={chipList}
          userId={userId}
          aiHelp={aiHelp}
          askAge={refusedRun === null || refusedRun === visit.run ? askAge : null}
          onAgeRefused={() => {
            setRefusedRun(visit.run);
          }}
          visitorSignIn={visitorSignIn}
          receiptId={visit.receiptId}
          open={visit.open}
          onClose={() => {
            setVisit((v) => ({ ...v, open: false }));
            // Closed on the page (✕, Escape): its entry goes, as Back would.
            if (entry.current) {
              entry.current = false;
              window.history.back();
            }
          }}
        />
      </Suspense>
    ) : null;
  if (trigger === "button")
    return (
      <>
        {button}
        {sheet}
      </>
    );
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="shop-rate">
      <h2 className="text-h2">How was your visit?</h2>
      {button}
      {sheet}
    </Card>
  );
}
