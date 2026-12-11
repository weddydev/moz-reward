"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import type { YearMonth } from "@/lib/age";
import { AgeCheckForm, AgeRefused, type AgeRefusal } from "./AgeCheck";

/**
 * The sell page before a customer's first listing (P4-03 plan §7): the 18+ question inline, in place of the form.
 * Confirmed → the page reloads its data and shows the form; under 18 (or still locked) → the under-18 message, and
 * browsing the Market stays open. The server refuses a listing from anyone not confirmed on its own.
 */
export function SellAgeGate({
  today,
  refusal,
}: {
  today: YearMonth;
  refusal: AgeRefusal | null;
}): React.JSX.Element {
  const router = useRouter();
  const [refused, setRefused] = useState(refusal);
  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="sell-adult">
      <h2 className="text-h3">Selling is for people aged 18 or over</h2>
      {refused ? (
        <AgeRefused refusal={refused} />
      ) : (
        <>
          <p className="text-body text-ink-2">
            Before your first listing, please confirm you&apos;re 18 or over. We ask once.
          </p>
          <AgeCheckForm
            today={today}
            onConfirmed={() => {
              router.refresh();
            }}
            onRefused={setRefused}
          />
        </>
      )}
    </Card>
  );
}
