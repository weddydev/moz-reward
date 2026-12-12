"use client";

import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { callAction } from "@/features/offers/call-action";
import {
  AGE_MESSAGES,
  ageDoubleCheck,
  birthYearOptions,
  DELETE_ACCOUNT_PATH,
  monthName,
  PRIVACY_PATH,
  type YearMonth,
} from "@/lib/age";
import { confirmAdultAction } from "./actions";

/** Where the answer left the customer: still asking, or refused (under 18, or under 13 with its own words). */
export type AgeRefusal = "under_18" | "under_13";

const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: monthName(i + 1),
}));

/** The under-18 (or under-13) message: the same for a fresh answer and for an account still locked by one. */
export function AgeRefused({
  refusal,
  testId = "age-refused",
}: {
  refusal: AgeRefusal;
  testId?: string;
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3" role="status" data-testid={testId}>
      <Icon icon={ShieldAlert} size={24} className="text-gold-deep mt-0.5 shrink-0" />
      {refusal === "under_13" ? (
        <p className="text-body" data-testid="age-under-13">
          {AGE_MESSAGES.under13}{" "}
          <a href={DELETE_ACCOUNT_PATH} className="font-semibold underline underline-offset-2">
            How to delete your account
          </a>
        </p>
      ) : (
        <p className="text-body" data-testid="age-under-18">
          {AGE_MESSAGES.under18}
        </p>
      )}
    </div>
  );
}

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
}: {
  /** This month in London (from the server), for the year choices. */
  today: YearMonth;
  onConfirmed: () => void;
  onRefused?: (refusal: AgeRefusal) => void;
}): React.JSX.Element {
  const [month, setMonth] = useState("");
  const [year, setYear] = useState("");
  const [step, setStep] = useState<"ask" | "check">("ask");
  const [refused, setRefused] = useState<AgeRefusal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const born: YearMonth | null =
    month && year ? { month: Number(month), year: Number(year) } : null;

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
        // One group named by its question, so a screen reader hears "When were you born?" with Month and Year
        // (P4-A close design LOW, WCAG 1.3.1).
        <fieldset className="flex min-w-0 flex-col">
          <legend className="text-body mb-4">When were you born?</legend>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Month"
              placeholder="Month"
              options={MONTHS}
              value={month}
              onChange={(e) => {
                setMonth(e.target.value);
                setError(null);
              }}
              data-testid="age-month"
            />
            <Select
              label="Year"
              placeholder="Year"
              options={birthYearOptions(today).map((y) => ({
                value: String(y),
                label: String(y),
              }))}
              value={year}
              onChange={(e) => {
                setYear(e.target.value);
                setError(null);
              }}
              data-testid="age-year"
            />
          </div>
        </fieldset>
      ) : born ? (
        <p className="text-h3" data-testid="age-double-check">
          {ageDoubleCheck(born)}
        </p>
      ) : null}
      {error ? (
        <p className="text-small text-danger" role="alert" data-testid="age-error">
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
        <Button type="submit" loading={busy} celebrate={false} data-testid="age-submit">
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
