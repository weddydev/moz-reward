"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { TAX_NUMBER_HINT, TAX_NUMBER_LABEL } from "@/lib/tax-number";
import { SettingsCard } from "./SettingsCard";
import { type ActionResult, useSettingsSave } from "./use-settings-save";

/**
 * A shop's tax number outside the UK (IC-5, docs/plans/countries.md release 2, H3), for its invoices alone. The owner
 * edits it in Settings, the admin owner on the shop's admin page: `save` is that page's own action. The server
 * checks the number and the country.
 */
export function TaxNumberCard({
  shopId,
  initial,
  save: saveAction,
}: {
  shopId: string;
  initial: string;
  save: (input: {
    shopId: string;
    taxNumber: string;
  }) => Promise<ActionResult<{ hasNumber: boolean }>>;
}): React.JSX.Element {
  const [taxNumber, setTaxNumber] = useState(initial);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();

  async function submit(): Promise<{ hasNumber: boolean } | false> {
    const saved = await save(() => saveAction({ shopId, taxNumber }), "Tax number saved.");
    // As it is stored and printed.
    if (saved) setTaxNumber(taxNumber.replace(/\s+/g, "").toUpperCase());
    return saved;
  }

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Tax number"
      description="For the invoices of the Moz Rewards plan. Customers never see it."
      testId="settings-tax-number"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={submit}
          data-testid="settings-tax-number-save"
        >
          Save tax number
        </Button>
      }
    >
      <TextField
        label={TAX_NUMBER_LABEL}
        hint={TAX_NUMBER_HINT}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={60}
        value={taxNumber}
        error={errors["taxNumber"]}
        errorKey={attempt}
        onChange={(e) => {
          setTaxNumber(e.target.value);
          clearError("taxNumber");
        }}
      />
    </SettingsCard>
  );
}
