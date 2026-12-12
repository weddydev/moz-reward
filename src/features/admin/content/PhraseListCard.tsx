"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { CONTENT_SETTING_INPUTS } from "@/lib/content-settings";
import { useHydrated } from "@/lib/use-hydrated";
import { countText, phraseLines, phraseListErrors } from "./content-editor-model";
import { saveContentSettingAction } from "./settings-actions";
import { SaveProblems, useVersionedSave } from "./use-versioned-save";

/**
 * Prohibited keywords and allowed phrases on Content settings (P4-09 plan §5; COMPLIANCE §4): one textarea, one
 * phrase per line, the count against the cap as it is typed ("1,000 of 2,000"), and every line that is too long, empty
 * once normalised, or the same as an earlier line once normalised named as a field error before anything is sent.
 * Changes apply to new and edited listings only (decision 2).
 */

const SHOWN_ERRORS = 3;

export function PhraseListCard({
  settingKey,
  title,
  description,
  fieldLabel,
  phrases,
  max,
  maxLength,
  version,
  testId,
}: {
  settingKey: "prohibited_keywords" | "allowed_keyword_exceptions";
  title: string;
  description: string;
  fieldLabel: string;
  phrases: readonly string[];
  max: number;
  maxLength: number;
  version: string | null;
  testId: string;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [text, setText] = useState(phrases.join("\n"));
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const { saving, conflict, error, save, clearError } = useVersionedSave(version);
  const lines = phraseLines(text);
  const formId = `${testId}-form`;

  async function submit(): Promise<void> {
    clearError();
    const errors = phraseListErrors(lines, { max, maxLength });
    if (errors.length > 0) {
      const more = errors.length - SHOWN_ERRORS;
      setFieldError(
        errors.slice(0, SHOWN_ERRORS).join(" ") + (more > 0 ? ` And ${String(more)} more.` : ""),
      );
      setTries((t) => t + 1);
      return;
    }
    setFieldError(undefined);
    const value = lines.map((l) => l.text);
    if (JSON.stringify(value) === JSON.stringify(phrases)) {
      toast("Nothing has changed.", "info");
      return;
    }
    const parsed = CONTENT_SETTING_INPUTS[settingKey].safeParse(value);
    if (!parsed.success) {
      setFieldError("This list can't be saved. Check each line.");
      setTries((t) => t + 1);
      return;
    }
    await save(
      (base) =>
        saveContentSettingAction({ key: settingKey, value: parsed.data, baseUpdatedAt: base }),
      `${title} saved.`,
    );
  }

  return (
    <SettingsCard
      title={title}
      description={description}
      testId={testId}
      footer={
        <Button
          type="submit"
          form={formId}
          disabled={!hydrated}
          loading={saving}
          celebrate={false}
          data-testid={`${testId}-save`}
        >
          Save list
        </Button>
      }
    >
      <form
        id={formId}
        noValidate
        className="flex flex-col gap-2"
        data-hydrating={hydrated ? undefined : ""}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextArea
          label={fieldLabel}
          hint={`One per line, up to ${String(maxLength)} characters each.`}
          rows={8}
          autoComplete="off"
          spellCheck={false}
          disabled={!hydrated}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          error={fieldError}
          errorKey={tries}
          data-testid={`${testId}-text`}
        />
        <p className="text-small text-ink-2 flex flex-wrap justify-between gap-x-4 gap-y-1">
          <span data-testid={`${testId}-count`}>{countText(lines.length, max)}</span>
          <span data-testid={`${testId}-note`}>Applies to new and edited listings only.</span>
        </p>
        <SaveProblems conflict={conflict} error={error} testId={testId} />
      </form>
    </SettingsCard>
  );
}
