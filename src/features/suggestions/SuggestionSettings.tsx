"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { type FieldErrors, firstErrors } from "@/features/offers/editor-model";
import {
  DEFAULT_TEMPLATES,
  SUGGESTION_KINDS,
  type SuggestionDraft,
  type SuggestionKind,
  WINBACK_THRESHOLDS,
  type WinbackThreshold,
} from "@/lib/suggestions";
import { saveSuggestionSettingsAction } from "./actions";
import { DraftFieldset } from "./DraftFieldset";
import { type DraftFields, draftFromFields, fieldsOf, runsText } from "./view";

type Template = { own: boolean; fields: DraftFields };

const TEMPLATE_TITLE: Record<SuggestionKind, string> = {
  birthday: "Birthday template",
  winback: "Win-back template",
};

/**
 * The owner's Suggestions settings (P3-10; PRODUCT §10 "Owner can save a default template", threshold 30/60/90):
 * the win-back threshold the next run uses, and a template per kind. New drafts copy the template; drafts already in
 * the inbox keep theirs. `lock`: why the plan pauses changes (restricted shop), or null.
 */
export function SuggestionSettingsForm({
  shopId,
  winbackDays,
  templates,
  lock,
}: {
  shopId: string;
  winbackDays: WinbackThreshold;
  templates: Record<SuggestionKind, SuggestionDraft | null>;
  lock: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [, start] = useTransition();
  const [days, setDays] = useState<WinbackThreshold>(winbackDays);
  const [own, setOwn] = useState<Record<SuggestionKind, Template>>(() => ({
    birthday: {
      own: templates.birthday !== null,
      fields: fieldsOf(templates.birthday ?? DEFAULT_TEMPLATES.birthday),
    },
    winback: {
      own: templates.winback !== null,
      fields: fieldsOf(templates.winback ?? DEFAULT_TEMPLATES.winback),
    },
  }));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [tries, setTries] = useState(0);
  const locked = lock !== null;

  const save = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const res = await callAction(() =>
      saveSuggestionSettingsAction({
        shopId,
        winbackDays: days,
        templates: {
          birthday: own.birthday.own ? draftFromFields(own.birthday.fields) : null,
          winback: own.winback.own ? draftFromFields(own.winback.fields) : null,
        },
      }),
    );
    setBusy(false);
    if (res.ok) {
      setErrors({});
      toast(res.data.message, "success");
      start(() => {
        router.refresh();
      });
      return;
    }
    setErrors(firstErrors(res.error.fieldErrors));
    setTries((n) => n + 1);
    toast(
      res.error.code === "VALIDATION" ? "Check the highlighted fields." : res.error.message,
      "error",
    );
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      data-testid="suggestion-settings"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-2" data-testid="suggestion-threshold">
          <SegmentedControl
            label="Win-back after"
            value={String(days) as `${WinbackThreshold}`}
            options={WINBACK_THRESHOLDS.map((d) => ({
              value: String(d) as `${WinbackThreshold}`,
              label: `${String(d)} days`,
              disabled: locked,
            }))}
            onChange={(v) => {
              setDays(Number(v) as WinbackThreshold);
            }}
          />
          <p className="text-small text-ink-2">
            Members who haven&apos;t visited for this long get a win-back draft. The next run uses
            it.
          </p>
        </div>
        {SUGGESTION_KINDS.map((kind) => {
          const t = own[kind];
          return (
            <section
              key={kind}
              aria-label={TEMPLATE_TITLE[kind]}
              className="border-line flex flex-col gap-3 border-t pt-4"
              data-testid={`suggestion-template-${kind}`}
            >
              <h3 className="text-h3">{TEMPLATE_TITLE[kind]}</h3>
              <Switch
                checked={t.own}
                disabled={locked}
                onCheckedChange={(on) => {
                  setOwn((s) => ({ ...s, [kind]: { ...s[kind], own: on } }));
                }}
                label="Use my own template"
                description="New drafts start from it. Drafts already waiting keep their text."
              />
              {t.own ? (
                <DraftFieldset
                  value={t.fields}
                  onChange={(fields) => {
                    setOwn((s) => ({ ...s, [kind]: { ...s[kind], fields } }));
                  }}
                  errors={errors}
                  prefix={`templates.${kind}.`}
                  tries={tries}
                  testId={`suggestion-template-${kind}-fields`}
                  disabled={locked}
                />
              ) : (
                <div className="bg-surface-2 flex flex-col gap-1 rounded-xl px-4 py-3">
                  <p className="text-body font-semibold">{DEFAULT_TEMPLATES[kind].title}</p>
                  <p className="text-small">{DEFAULT_TEMPLATES[kind].description}</p>
                  <p className="text-small text-ink-2">
                    {runsText(DEFAULT_TEMPLATES[kind].validDays)} · Our default
                  </p>
                </div>
              )}
            </section>
          );
        })}
      </fieldset>
      {lock ? <p className="text-small text-ink-2">{lock}</p> : null}
      <Button
        type="submit"
        size={46}
        celebrate={false}
        loading={busy}
        disabled={locked}
        className="self-start"
        data-testid="suggestion-settings-save"
      >
        Save settings
      </Button>
    </form>
  );
}
