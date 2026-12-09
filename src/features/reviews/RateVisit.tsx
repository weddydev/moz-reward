"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { ReviewShop } from "./ReviewSheet";

const loadSheet = () => import("./ReviewSheet");
const ReviewSheet = lazy(loadSheet);

const RATE_EVENT = "moz:rate-visit";

/** This page's address with or without `?rate=1` (the landing's "rate" link, PRODUCT §7). */
function rateUrl(rate: boolean): string {
  const url = new URL(window.location.href);
  if (rate) url.searchParams.set("rate", "1");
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
  window.history.pushState(SHEET_STATE, "", rateUrl(receiptId === null));
}

/** Opens the page's review sheet for a receipt (`RateVisit` listens). */
export function rateReceipt(receiptId: string): void {
  window.dispatchEvent(new CustomEvent(RATE_EVENT, { detail: receiptId }));
}

/** The shop page's "Rate your visit" row with its sheet (P3-01). `autoOpen`: arrived from the landing's link. */
export function RateVisit({
  shop,
  userId,
  aiHelp,
  autoOpen,
}: {
  shop: ReviewShop;
  userId: string;
  aiHelp: boolean;
  autoOpen: boolean;
}): React.JSX.Element {
  // `run` counts the openings: each one is a fresh sheet.
  const [visit, setVisit] = useState({
    run: autoOpen ? 1 : 0,
    receiptId: null as string | null,
    open: autoOpen,
  });
  /**
   * The open sheet has its own history entry, so Back closes it instead of leaving the page (P3-14, FOLLOWUPS #185).
   * A sheet opened without a receipt carries `?rate=1`, so a refresh reopens it (with its draft, #184).
   */
  const entry = useRef(false);

  useEffect(() => {
    let arrive: number | undefined;
    if (autoOpen && !entry.current) {
      entry.current = true;
      // Arrived open: the page itself stays behind the sheet's entry, unless this is a refresh on that entry. A tick
      // later: Next.js patches history in its own effect, after this one, and entries written before it would miss
      // the router's state (and the router the address).
      arrive = window.setTimeout(() => {
        arrive = undefined;
        if (onSheetEntry()) return;
        window.history.replaceState(null, "", rateUrl(false));
        window.history.pushState(SHEET_STATE, "", rateUrl(true));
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
      if (arrive !== undefined) {
        window.clearTimeout(arrive);
        entry.current = false;
      }
      window.removeEventListener(RATE_EVENT, onRate);
      window.removeEventListener("popstate", onPop);
    };
  }, [autoOpen]);

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="shop-rate">
      <h2 className="text-h2">How was your visit?</h2>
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
      >
        Rate your visit
      </Button>
      {visit.run > 0 ? (
        <Suspense fallback={null}>
          <ReviewSheet
            key={visit.run}
            shop={shop}
            userId={userId}
            aiHelp={aiHelp}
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
      ) : null}
    </Card>
  );
}
