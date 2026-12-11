"use client";

import { ChevronRight, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/Toast";
import { AgeRefused, type AgeRefusal, AgeSheet } from "@/features/age/AgeCheck";
import type { YearMonth } from "@/lib/age";

/**
 * Me's "Confirm you're 18 or over" row (P4-03 plan D4, §7; §9 open question (b), SHOULD 6): offered until the
 * customer confirms (then gone), neutral words that don't list what it unlocks; while an under-18 answer locks the
 * question, the under-18 message instead. Not behind the `marketplace` flag.
 */
export function AgeRow({
  today,
  refusal,
}: {
  today: YearMonth;
  refusal: AgeRefusal | null;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(refusal);
  if (refused)
    return (
      <Card className="p-4" data-testid="me-age">
        <AgeRefused refusal={refused} />
      </Card>
    );
  return (
    <Card className="p-0" data-testid="me-age">
      <button
        type="button"
        className="flex min-h-14 w-full items-center gap-3 p-4 text-left"
        onClick={() => {
          setOpen(true);
        }}
        data-testid="me-age-open"
      >
        <Icon icon={ShieldCheck} size={24} className="text-gold-deep shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold">Confirm you&apos;re 18 or over</span>
          <span className="text-small text-ink-2">
            We ask once. We don&apos;t keep your date of birth.
          </span>
        </span>
        <Icon icon={ChevronRight} size={20} />
      </button>
      <AgeSheet
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        today={today}
        onConfirmed={() => {
          setOpen(false);
          toast("Thanks. You're confirmed as 18 or over.", "success");
          router.refresh();
        }}
        onRefused={setRefused}
      />
    </Card>
  );
}
