"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { TextField } from "@/components/ui/TextField";
import type { CountryCode } from "@/lib/countries";
import { saveBusinessAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

/** Google's own Place ID finder: the owner searches their shop and copies the ID (PRODUCT §14 "helper link"). */
export const PLACE_ID_FINDER_URL =
  "https://developers.google.com/maps/documentation/places/web-service/place-id#find-id";

/**
 * Google Place ID (where "Post on Google" sends a review, PRODUCT §7) and the optional VAT number. The format
 * checks run on the server; a bad value names its field and nothing is saved. Outside the UK there is no VAT field: it
 * takes UK numbers only and prints on customers' receipts (IC-5, H3); such a shop has the `TaxNumberCard`.
 */
export function BusinessCard({
  shopId,
  initial,
  country,
}: {
  shopId: string;
  initial: { googlePlaceId: string; vatNumber: string };
  country: CountryCode;
}): React.JSX.Element {
  const [form, setForm] = useState(initial);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    clearError(key);
  };

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Business details"
      description={
        country === "GB"
          ? "Your Google listing, for reviews, and your VAT number if you have one."
          : "Your Google listing, for reviews."
      }
      testId="settings-business"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={() =>
            save(() => saveBusinessAction({ shopId, ...form }), "Business details saved.")
          }
          data-testid="settings-business-save"
        >
          Save details
        </Button>
      }
    >
      {/* One field a row: half the card cut a Place ID (27 characters). */}
      <div className="grid gap-4">
        <div className="flex flex-col gap-2">
          <TextField
            label="Google Place ID"
            hint="Optional. Starts with ChIJ, for example."
            autoComplete="off"
            spellCheck={false}
            value={form.googlePlaceId}
            error={errors["googlePlaceId"]}
            errorKey={attempt}
            onChange={set("googlePlaceId")}
          />
          <a
            href={PLACE_ID_FINDER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-small text-ink-2 inline-flex min-h-11 items-center gap-1 underline underline-offset-4"
            data-testid="settings-place-id-help"
          >
            Find your Place ID on Google
            <Icon icon={ExternalLink} size={14} />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>
        {country === "GB" ? (
          <TextField
            label="VAT number"
            hint="Optional. For example GB123456789."
            autoComplete="off"
            spellCheck={false}
            value={form.vatNumber}
            error={errors["vatNumber"]}
            errorKey={attempt}
            onChange={set("vatNumber")}
          />
        ) : null}
      </div>
    </SettingsCard>
  );
}
