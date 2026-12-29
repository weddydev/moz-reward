"use client";

import { useId } from "react";
import { Select } from "@/components/ui/Select";
import { birthYearOptions, monthName, type YearMonth } from "@/lib/age";

const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: monthName(i + 1),
}));

/** The selects' values as chosen; empty = not chosen (no default that passes, P4-03 §9 MUST 5). */
export type BirthDraft = { month: string; year: string };
export const EMPTY_BIRTH: BirthDraft = { month: "", year: "" };

/** The answer once both are chosen. */
export const bornOf = ({ month, year }: BirthDraft): YearMonth | null =>
  month && year ? { month: Number(month), year: Number(year) } : null;

/**
 * "When were you born?": birth month and year, for the 18+ question (`AgeCheckForm`) and the join sheet (IC-4). One
 * group named by its question, so a screen reader hears it with Month and Year (P4-A close design LOW, WCAG 1.3.1).
 */
export function BirthFields({
  today,
  value,
  onChange,
  error,
  errorId,
  monthId,
  yearId,
}: {
  /** This month in London (from the server), for the year choices. */
  today: YearMonth;
  value: BirthDraft;
  onChange: (next: BirthDraft) => void;
  /** Something is wrong: an empty select is marked. The words are the caller's, in the element `errorId`. */
  error: boolean;
  errorId: string;
  monthId?: string;
  yearId?: string;
}): React.JSX.Element {
  const auto = useId();
  const describedBy = error ? errorId : undefined;
  return (
    <fieldset className="flex min-w-0 flex-col">
      <legend className="text-body mb-4">When were you born?</legend>
      <div className="grid grid-cols-2 gap-3">
        <Select
          id={monthId ?? `${auto}-month`}
          label="Month"
          placeholder="Month"
          options={MONTHS}
          value={value.month}
          aria-invalid={error && !value.month ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            onChange({ ...value, month: e.target.value });
          }}
          data-testid="age-month"
        />
        <Select
          id={yearId ?? `${auto}-year`}
          label="Year"
          placeholder="Year"
          options={birthYearOptions(today).map((y) => ({ value: String(y), label: String(y) }))}
          value={value.year}
          aria-invalid={error && !value.year ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            onChange({ ...value, year: e.target.value });
          }}
          data-testid="age-year"
        />
      </div>
    </fieldset>
  );
}
