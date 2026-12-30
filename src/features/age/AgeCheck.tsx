"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { callAction } from "@/features/offers/call-action";
import { AGE_MESSAGES, ageDoubleCheck, PRIVACY_PATH, type YearMonth } from "@/lib/age";
import { confirmAdultAction } from "./actions";
import { AgeRefused, type AgeRefusal } from "./AgeRefused";
import { BirthFields, bornOf, EMPTY_BIRTH } from "./BirthFields";

export { AgeRefused, type AgeRefusal };

/**
 * The 18+ question (P4-03 plan §4; §9 MUST 5, 7, 8): birth month and year, both selects starting empty (no default
 * that passes), then one neutral double-check ("January 2009, is that right?") whatever the answer means, then the
 * server decides. Says what is kept for both outcomes. Confirmed or already confirmed → `onConfirmed`; under 18,
 * under 13 or locked → the matching message, and the form isn't offered again.
 */
export function AgeCheckForm({
  today,
  onConfirmed,
  onRefused,
  quiet = false,
}: {
  /** This month in London (from the server), for the year choices. */
  today: YearMonth;
  onConfirmed: () => void;
  onRefused?: (refusal: AgeRefusal) => void;
  /** Inside another sheet: outlined, so it doesn't outrank that sheet's own choices. */
  quiet?: boolean;
}): React.JSX.Element {
  const [birth, setBirth] = useState(EMPTY_BIRTH);
  const [step, setStep] = useState<"ask" | "check">("ask");
  const [refused, setRefused] = useState<AgeRefusal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const [busy, setBusy] = useState(false);
  const born = bornOf(birth);

  async function send(answer: YearMonth): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await callAction(() => confirmAdultAction(answer));
    setBusy(false);
    if (!res.ok) {
      setStep("ask");
      setError(res.error.message);
      return;
    }
    const { outcome } = res.data;
    if (outcome === "confirmed" || outcome === "already") {
      onConfirmed();
      return;
    }
    const refusal: AgeRefusal = outcome === "under_13" ? "under_13" : "under_18";
    setRefused(refusal);
    onRefused?.(refusal);
  }

  if (refused) return <AgeRefused refusal={refused} />;

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="age-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (step === "check" && born) void send(born);
        else if (born) setStep("check");
        else setError(AGE_MESSAGES.invalid);
      }}
    >
      {step === "ask" ? (
        <BirthFields
          today={today}
          value={birth}
          onChange={(next) => {
            setBirth(next);
            setError(null);
          }}
          error={error !== null}
          errorId={errorId}
        />
      ) : born ? (
        <p className="text-h3" data-testid="age-double-check">
          {ageDoubleCheck(born)}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-small text-danger" role="alert" data-testid="age-error">
          {error}
        </p>
      ) : null}
      <div className="text-small text-ink-2 flex flex-col gap-1" data-testid="age-kept">
        <p>{AGE_MESSAGES.kept}</p>
        <p>{AGE_MESSAGES.keptUnder18}</p>
        <p>
          <a href={PRIVACY_PATH} className="font-semibold underline underline-offset-2">
            How we use your data
          </a>
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        {step === "check" ? (
          <Button
            type="button"
            variant="ghost"
            celebrate={false}
            onClick={() => {
              setStep("ask");
            }}
            data-testid="age-change"
          >
            Change
          </Button>
        ) : null}
        <Button
          type="submit"
          variant={quiet ? "orbit" : "molten"}
          size={quiet ? 46 : 54}
          loading={busy}
          celebrate={false}
          data-testid="age-submit"
        >
          {step === "check" ? "Yes, that's right" : "Continue"}
        </Button>
      </div>
    </form>
  );
}

/** The 18+ question as a sheet (phones) or modal (desktop), DESIGN §6. */
export function AgeSheet({
  open,
  onClose,
  today,
  onConfirmed,
  onRefused,
}: {
  open: boolean;
  onClose: () => void;
  today: YearMonth;
  onConfirmed: () => void;
  onRefused?: (refusal: AgeRefusal) => void;
}): React.JSX.Element {
  return (
    <ResponsiveDialog
      open={open}
      onClose={onClose}
      historyBack
      title="Confirm you're 18 or over"
      description="We ask once, before you sell or contact a seller on the Market."
    >
      {open ? (
        <AgeCheckForm
          today={today}
          onConfirmed={onConfirmed}
          {...(onRefused ? { onRefused } : {})}
        />
      ) : null}
    </ResponsiveDialog>
  );
}
