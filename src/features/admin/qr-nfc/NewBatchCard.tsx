"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { BATCH_LIMITS } from "@/lib/nfc-tag";
import { useHydrated } from "@/lib/use-hydrated";
import { createTagBatchAction } from "./actions";
import { pluralTags } from "./view";

/**
 * A new batch of tag IDs (P2-14): shop codes (one shop or many, separated by commas, spaces or new lines) and how
 * many tags each. The sheet is generated in the background; the batch list shows it when ready.
 */
export function NewBatchCard(): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [shops, setShops] = useState("");
  const [perShop, setPerShop] = useState("1");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    setBusy(true);
    try {
      const res = await createTagBatchAction({ shops, tagsPerShop: Number(perShop) });
      if (!res.ok) {
        const f = res.error.fieldErrors ?? {};
        const fields = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[0]]));
        // A business refusal (unknown code, closed shop, too many tags) belongs to the shop list.
        setErrors(Object.keys(f).length > 0 ? fields : { shops: res.error.message });
        setFormError(null);
        setTries((n) => n + 1);
        return;
      }
      setErrors({});
      setFormError(null);
      setShops("");
      toast(
        `Batch started: ${pluralTags(res.data.tags)}. The sheet appears below when ready.`,
        "success",
      );
      router.refresh();
    } catch {
      setFormError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard
      title="New batch"
      description={`Tag IDs and a printable sheet for one shop or many: up to ${String(BATCH_LIMITS.maxShops)} shops, ${String(BATCH_LIMITS.maxTagsPerShop)} tags each, ${String(BATCH_LIMITS.maxTotal)} in all.`}
      testId="new-batch"
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        data-testid="new-batch-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <fieldset
          disabled={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
          className="contents"
        >
          <TextArea
            label="Shop codes"
            hint="Separate them with commas, spaces or new lines."
            rows={3}
            maxLength={2000}
            autoComplete="off"
            spellCheck={false}
            value={shops}
            onChange={(e) => {
              setShops(e.target.value);
            }}
            error={errors["shops"]}
            errorKey={tries}
            data-testid="new-batch-shops"
          />
          <TextField
            label="Tags per shop"
            inputMode="numeric"
            autoComplete="off"
            className="sm:max-w-48"
            value={perShop}
            onChange={(e) => {
              setPerShop(e.target.value);
            }}
            error={errors["tagsPerShop"]}
            errorKey={tries}
            data-testid="new-batch-per-shop"
          />
          {formError ? (
            <p role="alert" className="text-small text-danger">
              {formError}
            </p>
          ) : null}
          <div>
            <Button type="submit" size={46} loading={busy} data-testid="new-batch-submit">
              Make batch
            </Button>
          </div>
        </fieldset>
      </form>
    </SettingsCard>
  );
}
