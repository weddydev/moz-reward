"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { ReviewShop } from "./ReviewSheet";

const loadSheet = () => import("./ReviewSheet");
const ReviewSheet = lazy(loadSheet);

const RATE_EVENT = "moz:rate-visit";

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

  useEffect(() => {
    const onRate = (e: Event): void => {
      const receiptId = (e as CustomEvent<string>).detail;
      setVisit((v) => ({ run: v.run + 1, receiptId, open: true }));
    };
    window.addEventListener(RATE_EVENT, onRate);
    return () => {
      window.removeEventListener(RATE_EVENT, onRate);
    };
  }, []);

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
              if (autoOpen) window.history.replaceState(null, "", window.location.pathname);
            }}
          />
        </Suspense>
      ) : null}
    </Card>
  );
}
