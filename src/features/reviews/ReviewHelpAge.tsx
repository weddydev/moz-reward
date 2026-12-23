"use client";

import { useRouter } from "next/navigation";
import { lazy, Suspense, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { YearMonth } from "@/lib/age";

const AgeCheckForm = lazy(async () => ({
  default: (await import("@/features/age/AgeCheck")).AgeCheckForm,
}));

/** Once its code is there: on a small phone the form would open behind the sheet's footer. */
const intoView = (el: HTMLElement | null): void => {
  el?.scrollIntoView({ block: "nearest" });
};

/**
 * Where "Help me write it" goes for a member who hasn't confirmed they are 18 or over (human, 23 Dec 2026: the button
 * was simply missing, with nothing to say why). The question opens here in the sheet, not in a second one on top: the
 * sheet has a history entry of its own (`RateVisit`), and the half-written review stays in view. The same for every
 * rating (COMPLIANCE §1).
 */
export function ReviewHelpAge({
  today,
  keepFocus,
  onRefused,
  onConfirmed,
}: {
  today: YearMonth;
  /** The pressed button is about to go: keep the focus in the sheet. */
  keepFocus: () => void;
  onRefused?: (() => void) | undefined;
  onConfirmed: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  if (asking)
    return (
      <Suspense fallback={null}>
        <div ref={intoView} data-testid="review-help-age-form">
          <AgeCheckForm
            quiet
            today={today}
            onRefused={() => {
              keepFocus();
              onRefused?.();
            }}
            onConfirmed={() => {
              onConfirmed();
              // So the sheet doesn't ask again the next time it opens.
              router.refresh();
            }}
          />
        </div>
      </Suspense>
    );
  return (
    <div className="flex flex-col gap-2" data-testid="review-help-age">
      <p className="text-small text-ink-2">
        Want help writing it? Review help is for people aged 18 or over. We ask once.
      </p>
      <Button
        variant="ghost"
        size={46}
        block
        celebrate={false}
        onClick={() => {
          setAsking(true);
          keepFocus();
        }}
      >
        Confirm your age
      </Button>
    </div>
  );
}
