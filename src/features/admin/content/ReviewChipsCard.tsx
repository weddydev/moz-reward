"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { CONTENT_SETTING_INPUTS } from "@/lib/content-settings";
import { CHIPS_ACTIVE_MAX, type FeedbackChip } from "@/lib/feedback";
import { useHydrated } from "@/lib/use-hydrated";
import { chipErrors } from "./content-editor-model";
import { LabelList, type LabelRow } from "./LabelList";
import { saveContentSettingAction } from "./settings-actions";
import { SaveProblems, useVersionedSave } from "./use-versioned-save";

/**
 * Review chips on Content settings (P4-09 plan §5; PRODUCT §7; COMPLIANCE §1): the phrases a customer can tick on the
 * review sheet, the same for every rating. Edit, reorder, add, remove. The card sends the active list only; the server
 * retires a removed chip and retires-and-mints a reworded one (`mergeChips`, MUST 6), so past feedback keeps the words
 * the customer chose. Labels never point at a score, a review or a reward (NOTE 14).
 */

type Row = LabelRow & { id?: string | undefined };

export function ReviewChipsCard({
  chips,
  version,
}: {
  /** The active chips in order. */
  chips: readonly FeedbackChip[];
  version: string | null;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const next = useRef(0);
  const [rows, setRows] = useState<Row[]>(() =>
    chips.map((c) => ({ key: c.id, id: c.id, label: c.label })),
  );
  const [errors, setErrors] = useState<(string | undefined)[]>([]);
  const [formError, setFormError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const { saving, conflict, error, save, clearError } = useVersionedSave(version);

  async function submit(): Promise<void> {
    clearError();
    const checked = chipErrors(rows);
    setErrors(checked.rows);
    setFormError(checked.form);
    if (checked.form || checked.rows.some(Boolean)) {
      setTries((t) => t + 1);
      return;
    }
    const value = rows.map((r) => {
      const label = r.label.trim();
      return r.id ? { id: r.id, label } : { label };
    });
    if (JSON.stringify(value) === JSON.stringify(chips)) {
      toast("Nothing has changed.", "info");
      return;
    }
    const parsed = CONTENT_SETTING_INPUTS.review_chips.safeParse(value);
    if (!parsed.success) {
      setFormError("These chips can't be saved. Check each phrase.");
      setTries((t) => t + 1);
      return;
    }
    await save(
      (base) =>
        saveContentSettingAction({ key: "review_chips", value: parsed.data, baseUpdatedAt: base }),
      "Review chips saved.",
    );
  }

  return (
    <SettingsCard
      title="Review chips"
      description={
        <>
          The phrases customers can tick when they rate a visit.{" "}
          <strong data-testid="content-chips-same">Same chips for every rating.</strong>
        </>
      }
      testId="content-chips"
      footer={
        <Button
          type="submit"
          form="content-chips-form"
          disabled={!hydrated}
          loading={saving}
          celebrate={false}
          data-testid="content-chips-save"
        >
          Save chips
        </Button>
      }
    >
      <form
        id="content-chips-form"
        noValidate
        className="flex flex-col gap-3"
        data-hydrating={hydrated ? undefined : ""}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <LabelList
          rows={rows}
          errors={errors}
          errorKey={tries}
          onRows={(r) => {
            setRows(r);
            setErrors([]);
            setFormError(undefined);
          }}
          newRow={() => ({ key: `new-${String(++next.current)}`, label: "" })}
          fieldLabel={(i) => `Chip ${String(i + 1)}`}
          addLabel="Add a chip"
          max={CHIPS_ACTIVE_MAX}
          disabled={!hydrated}
          testId="content-chips"
        />
        <p className="text-small text-ink-2" data-testid="content-chips-note">
          Removed chips stay on past feedback. A reworded chip counts as a new one. No numbers,
          stars, £, or the words star, review, reward or free.
        </p>
        {formError ? (
          <p role="alert" className="text-small text-danger" data-testid="content-chips-form-error">
            {formError}
          </p>
        ) : null}
        <SaveProblems conflict={conflict} error={error} testId="content-chips" />
      </form>
    </SettingsCard>
  );
}
