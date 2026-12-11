"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toast";
import { clearAgeRefusalAction } from "@/features/age/actions";
import { callAction } from "@/features/offers/call-action";
import { AGE_CLEAR_REASON_LABELS, AGE_CLEAR_REASONS, type AgeClearReason } from "@/lib/age";

/**
 * The admin customer page's 18+ row (P4-03 plan §4, §9 SHOULD 3): when the customer confirmed 18 or over, or the
 * date of an under-18 answer with Clear (Owner or Support; a reason code only, audited; never sets the flag: the
 * customer answers again). The dates come from the page (an audited read); no birth data exists to show.
 */
export function CustomerAgeCheck({
  userId,
  confirmedOn,
  refusedOn,
}: {
  userId: string;
  confirmedOn: string | null;
  refusedOn: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<AgeClearReason | "">("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function clear(): Promise<void> {
    if (busy) return;
    if (!reason) {
      setError("Choose a reason.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await callAction(() => clearAgeRefusalAction({ userId, reason }));
    setBusy(false);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setOpen(false);
    toast("Under-18 answer cleared. They can answer again.", "success");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2" data-testid="customer-age">
      {confirmedOn ? (
        <p className="text-body" data-testid="customer-age-confirmed">
          Confirmed 18 or over on {confirmedOn}.
        </p>
      ) : refusedOn ? (
        <>
          <p className="text-body" data-testid="customer-age-refused">
            Answered under 18 on {refusedOn}. They can&apos;t answer again for 12 months unless you
            clear it.
          </p>
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            className="self-start"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
            data-testid="customer-age-clear"
          >
            Clear under-18 answer
          </Button>
        </>
      ) : (
        <p className="text-body text-ink-2" data-testid="customer-age-none">
          Not asked yet.
        </p>
      )}
      <ResponsiveDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Clear the under-18 answer?"
        description="They will be asked their birth month and year again. This doesn't confirm them as 18 or over."
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              celebrate={false}
              onClick={() => {
                setOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button
              loading={busy}
              celebrate={false}
              onClick={() => void clear()}
              data-testid="customer-age-clear-confirm"
            >
              Clear answer
            </Button>
          </div>
        }
      >
        <Select
          label="Reason"
          placeholder="Choose a reason"
          options={AGE_CLEAR_REASONS.map((r) => ({ value: r, label: AGE_CLEAR_REASON_LABELS[r] }))}
          value={reason}
          error={error ?? undefined}
          onChange={(e) => {
            setReason(e.target.value as AgeClearReason);
            setError(null);
          }}
          data-testid="customer-age-reason"
        />
      </ResponsiveDialog>
    </div>
  );
}
