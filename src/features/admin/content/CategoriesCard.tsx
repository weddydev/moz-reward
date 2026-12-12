"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { CONTENT_SETTING_INPUTS, type MarketplaceCategory } from "@/lib/content-settings";
import { useHydrated } from "@/lib/use-hydrated";
import { categoryErrors, newCategorySlug } from "./content-editor-model";
import { LabelList, type LabelRow } from "./LabelList";
import { saveContentSettingAction } from "./settings-actions";
import { SaveProblems, useVersionedSave } from "./use-versioned-save";

/**
 * Marketplace categories on Content settings (P4-09 plan §5; PRODUCT §13): rename, reorder, add, remove. A category
 * pending or live listings use can't be removed (its remove button is disabled and says how many; the server refuses
 * it too, decision 1). A new category's slug is made from its name once, on save; renaming keeps the slug.
 */

type Row = LabelRow & { slug?: string | undefined };

const listings = (n: number): string => `${String(n)} live ${n === 1 ? "listing" : "listings"}`;

export function CategoriesCard({
  categories,
  use,
  version,
}: {
  categories: readonly MarketplaceCategory[];
  /** Pending and live listings per slug. */
  use: Readonly<Record<string, number>>;
  version: string | null;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const next = useRef(0);
  const initial = (): Row[] =>
    categories.map((c) => {
      const n = use[c.slug] ?? 0;
      return {
        key: c.slug,
        slug: c.slug,
        label: c.label,
        removeBlocked: n > 0 ? listings(n) : undefined,
      };
    });
  const [rows, setRows] = useState<Row[]>(initial);
  const [errors, setErrors] = useState<(string | undefined)[]>([]);
  const [formError, setFormError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const { saving, conflict, error, save, clearError } = useVersionedSave(version);

  async function submit(): Promise<void> {
    clearError();
    const checked = categoryErrors(rows);
    setErrors(checked.rows);
    setFormError(checked.form);
    if (checked.form || checked.rows.some(Boolean)) {
      setTries((t) => t + 1);
      return;
    }
    const taken = new Set(rows.flatMap((r) => (r.slug ? [r.slug] : [])));
    const value = rows.map((r) => {
      const label = r.label.trim();
      if (r.slug) return { slug: r.slug, label };
      const slug = newCategorySlug(label, taken);
      taken.add(slug);
      return { slug, label };
    });
    if (JSON.stringify(value) === JSON.stringify(categories)) {
      toast("Nothing has changed.", "info");
      return;
    }
    const parsed = CONTENT_SETTING_INPUTS.marketplace_categories.safeParse(value);
    if (!parsed.success) {
      setFormError("These categories can't be saved. Check each name.");
      setTries((t) => t + 1);
      return;
    }
    await save(
      (base) =>
        saveContentSettingAction({
          key: "marketplace_categories",
          value: parsed.data,
          baseUpdatedAt: base,
        }),
      "Categories saved.",
    );
  }

  return (
    <SettingsCard
      title="Marketplace categories"
      description="The categories sellers choose from, in the order buyers see them. Renaming keeps every listing in its category."
      testId="content-categories"
      footer={
        <Button
          type="submit"
          form="content-categories-form"
          disabled={!hydrated}
          loading={saving}
          celebrate={false}
          data-testid="content-categories-save"
        >
          Save categories
        </Button>
      }
    >
      <form
        id="content-categories-form"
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
          fieldLabel={(i) => `Category ${String(i + 1)}`}
          addLabel="Add a category"
          max={30}
          disabled={!hydrated}
          testId="content-categories"
        />
        {formError ? (
          <p
            role="alert"
            className="text-small text-danger"
            data-testid="content-categories-form-error"
          >
            {formError}
          </p>
        ) : null}
        <SaveProblems conflict={conflict} error={error} testId="content-categories" />
      </form>
    </SettingsCard>
  );
}
