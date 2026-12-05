"use client";

import { TextArea, TextField } from "@/components/ui/TextField";
import { counter, type FieldErrors } from "@/features/offers/editor-model";
import { SUGGESTION_LIMITS as L } from "@/lib/suggestions";
import type { DraftFields } from "./view";

/**
 * A draft private offer's fields (P3-10): Edit and send, and the owner's saved templates. Controlled; the server's
 * zod answers every value (`errors` are its field errors under `prefix`, e.g. `edit.` or `templates.birthday.`).
 */
export function DraftFieldset({
  value,
  onChange,
  errors,
  prefix,
  tries,
  testId,
  disabled = false,
}: {
  value: DraftFields;
  onChange: (next: DraftFields) => void;
  errors: FieldErrors;
  prefix: string;
  tries: number;
  testId: string;
  disabled?: boolean;
}): React.JSX.Element {
  const set =
    (key: keyof DraftFields) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
      onChange({ ...value, [key]: e.target.value });
    };
  const error = (key: keyof DraftFields): string | undefined => errors[`${prefix}${key}`];
  return (
    <div className="flex flex-col gap-4" data-testid={testId}>
      <TextField
        label="Title"
        dir="auto"
        hint={counter(value.title, L.title)}
        value={value.title}
        onChange={set("title")}
        error={error("title")}
        errorKey={tries}
        disabled={disabled}
        data-testid={`${testId}-title`}
      />
      <TextArea
        label="What they get"
        dir="auto"
        hint={counter(value.description, L.description)}
        value={value.description}
        onChange={set("description")}
        error={error("description")}
        errorKey={tries}
        disabled={disabled}
        data-testid={`${testId}-description`}
      />
      <TextArea
        label="Terms (optional)"
        dir="auto"
        hint={counter(value.terms, L.terms)}
        value={value.terms}
        onChange={set("terms")}
        error={error("terms")}
        errorKey={tries}
        disabled={disabled}
      />
      <TextField
        label="Runs for (days from sending)"
        type="number"
        inputMode="numeric"
        min={L.minDays}
        max={L.maxDays}
        step={1}
        hint={`From ${String(L.minDays)} to ${String(L.maxDays)} days.`}
        value={value.validDays}
        onChange={set("validDays")}
        error={error("validDays")}
        errorKey={tries}
        disabled={disabled}
        className="sm:max-w-56"
        data-testid={`${testId}-days`}
      />
    </div>
  );
}
