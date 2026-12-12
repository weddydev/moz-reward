"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { templateArtUri } from "@/features/offers/use-banner-image";
import { SettingsCard } from "@/features/settings/SettingsCard";
import {
  BANNER_TEXT_TEMPLATE_IDS,
  type BannerTemplateTexts,
  CONTENT_SETTING_INPUTS,
} from "@/lib/content-settings";
import { useHydrated } from "@/lib/use-hydrated";
import { type BannerTextFieldErrors, bannerTextErrors } from "./content-editor-model";
import { saveContentSettingAction } from "./settings-actions";
import { SaveProblems, useVersionedSave } from "./use-versioned-save";

/**
 * Banner template texts on Content settings (P4-09 plan §5, decision 4): a row per offer banner template with its tile
 * as a thumbnail, the tile's name and the suggested headline (the builder's placeholder, never drawn unless the shop
 * types it). The headline takes only characters the banner font draws.
 */

type TemplateId = (typeof BANNER_TEXT_TEMPLATE_IDS)[number];

export function BannerTextsCard({
  texts,
  version,
}: {
  texts: BannerTemplateTexts;
  version: string | null;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [values, setValues] = useState<BannerTemplateTexts>(() => structuredClone(texts));
  const [errors, setErrors] = useState<Record<string, BannerTextFieldErrors>>({});
  const [tries, setTries] = useState(0);
  const { saving, conflict, error, save, clearError } = useVersionedSave(version);

  const edit = (id: TemplateId, field: "name" | "headline", text: string): void => {
    setValues((v) => ({ ...v, [id]: { ...v[id], [field]: text } }));
    setErrors((e) => {
      const { [id]: _drop, ...rest } = e;
      return rest;
    });
  };

  async function submit(): Promise<void> {
    clearError();
    const found = bannerTextErrors(values);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setTries((t) => t + 1);
      return;
    }
    const value = Object.fromEntries(
      BANNER_TEXT_TEMPLATE_IDS.map((id) => [
        id,
        { name: values[id].name.trim(), headline: values[id].headline.trim() },
      ]),
    );
    if (JSON.stringify(value) === JSON.stringify(texts)) {
      toast("Nothing has changed.", "info");
      return;
    }
    const parsed = CONTENT_SETTING_INPUTS.banner_template_texts.safeParse(value);
    if (!parsed.success) {
      setErrors({});
      toast("These texts can't be saved. Check each field.", "error");
      return;
    }
    await save(
      (base) =>
        saveContentSettingAction({
          key: "banner_template_texts",
          value: parsed.data,
          baseUpdatedAt: base,
        }),
      "Banner texts saved.",
    );
  }

  return (
    <SettingsCard
      title="Banner template texts"
      description="Each offer banner template's name and the headline the builder suggests. A suggestion is never drawn unless the shop types it."
      testId="content-banner-texts"
      footer={
        <Button
          type="submit"
          form="content-banner-texts-form"
          disabled={!hydrated}
          loading={saving}
          celebrate={false}
          data-testid="content-banner-texts-save"
        >
          Save texts
        </Button>
      }
    >
      <form
        id="content-banner-texts-form"
        noValidate
        className="flex flex-col gap-4"
        data-hydrating={hydrated ? undefined : ""}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <ul className="flex flex-col gap-4">
          {BANNER_TEXT_TEMPLATE_IDS.map((id, i) => (
            <li
              key={id}
              className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3"
              data-testid="content-banner-texts-row"
              data-template={id}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- an inline SVG data URI, as the builder's tiles */}
              <img
                src={templateArtUri(id)}
                alt=""
                className="border-line aspect-video w-28 shrink-0 rounded-lg border object-cover sm:mt-1"
                data-testid="content-banner-texts-thumb"
              />
              <div className="grid min-w-0 flex-1 gap-2 md:grid-cols-[2fr_3fr]">
                <TextField
                  label={`Template ${String(i + 1)} name`}
                  autoComplete="off"
                  disabled={!hydrated}
                  value={values[id].name}
                  onChange={(e) => {
                    edit(id, "name", e.target.value);
                  }}
                  error={errors[id]?.name}
                  errorKey={tries}
                  data-testid="content-banner-texts-name"
                />
                <TextField
                  label={`Template ${String(i + 1)} headline`}
                  autoComplete="off"
                  disabled={!hydrated}
                  value={values[id].headline}
                  onChange={(e) => {
                    edit(id, "headline", e.target.value);
                  }}
                  error={errors[id]?.headline}
                  errorKey={tries}
                  data-testid="content-banner-texts-headline"
                />
              </div>
            </li>
          ))}
        </ul>
        <SaveProblems conflict={conflict} error={error} testId="content-banner-texts" />
      </form>
    </SettingsCard>
  );
}
