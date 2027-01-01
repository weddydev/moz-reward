"use client";

import { CalendarPlus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { formatDate } from "@/lib/format-date";
import { CLOSURE_NOTE_MAX, MAX_CLOSURES } from "@/lib/shop-settings";
import { saveClosuresAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

type Closure = { date: string; note: string | null };

/** A calendar date read in London: noon UTC is the same date there in every season. */
export const closureLabel = (date: string): string => formatDate(new Date(`${date}T12:00:00Z`));

/**
 * Special closures (PRODUCT §14): whole days the shop is shut (bank holidays, a refit), today or later, each with
 * an optional note. Dates are calendar dates, so a clock-change day is just another date.
 */
export function ClosuresCard({
  shopId,
  initial,
  today,
}: {
  shopId: string;
  initial: Closure[];
  /** The London date today (YYYY-MM-DD): the earliest a closure can be. */
  today: string;
}): React.JSX.Element {
  const [rows, setRows] = useState<Closure[]>(initial);
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [addError, setAddError] = useState<string | undefined>();
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  const listError = useId();

  function add(): void {
    if (date === "") {
      setAddError("Choose a date.");
      return;
    }
    if (date < today) {
      setAddError("A closure can't be in the past.");
      return;
    }
    if (rows.some((r) => r.date === date)) {
      setAddError("That day is already in your closures.");
      return;
    }
    if (rows.length >= MAX_CLOSURES) {
      setAddError(`You can list up to ${String(MAX_CLOSURES)} closures.`);
      return;
    }
    const trimmed = note.trim();
    setRows((rs) =>
      [...rs, { date, note: trimmed === "" ? null : trimmed }].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
    );
    setDate("");
    setNote("");
    setAddError(undefined);
    clearError("closures");
  }

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Special closures"
      description="Days you're closed outside your usual hours. Customers see them on your shop page."
      testId="settings-closures"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={() => save(() => saveClosuresAction({ shopId, rows }), "Closures saved.")}
          data-testid="settings-closures-save"
        >
          Save closures
        </Button>
      }
    >
      <div className="flex flex-wrap items-start gap-3">
        <TextField
          className="w-full sm:w-52"
          type="date"
          label="Date"
          min={today}
          value={date}
          error={addError}
          errorKey={attempt}
          aria-describedby={errors["closures"] ? listError : undefined}
          onChange={(e) => {
            setDate(e.target.value);
            setAddError(undefined);
          }}
          data-testid="settings-closure-date"
        />
        <TextField
          className="grow basis-48 xl:basis-64"
          label="Note"
          hint="Optional, for example Bank holiday."
          maxLength={CLOSURE_NOTE_MAX}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
          data-testid="settings-closure-note"
        />
        <Button
          className="mt-1.5"
          variant="orbit"
          size={46}
          celebrate={false}
          icon={<Icon icon={CalendarPlus} size={16} />}
          onClick={add}
          data-testid="settings-closure-add"
        >
          Add
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="text-body text-ink-2">No closures coming up.</p>
      ) : (
        <ul className="divide-line flex flex-col divide-y" data-testid="settings-closure-list">
          {rows.map((r) => (
            <li key={r.date} className="flex items-center justify-between gap-3 py-2">
              <span className="text-body min-w-0">
                <span className="font-semibold">{closureLabel(r.date)}</span>
                {r.note ? <span className="text-ink-2"> · {r.note}</span> : null}
              </span>
              <IconButton
                icon={Trash2}
                label={`Remove the closure on ${closureLabel(r.date)}`}
                onClick={() => {
                  setRows((rs) => rs.filter((x) => x.date !== r.date));
                  clearError("closures");
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {errors["closures"] ? (
        <p
          id={listError}
          role="alert"
          className="text-small text-danger"
          data-testid="settings-closures-error"
        >
          {errors["closures"]}
        </p>
      ) : null}
    </SettingsCard>
  );
}
