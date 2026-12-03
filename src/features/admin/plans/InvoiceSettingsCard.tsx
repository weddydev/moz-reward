"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { useHydrated } from "@/lib/use-hydrated";
import { parseVatPercent, vatPercentText } from "../billing-view";
import { saveInvoiceSettingsAction } from "./actions";

export type InvoiceSettingsView = {
  supplierName: string;
  supplierAddress: string;
  companyNumber: string;
  vatRegistered: boolean;
  vatNumber: string | null;
  vatRateBps: number | null;
  /** "3 Dec 2026, 14:05", or null when never saved. */
  updated: string | null;
};

const EMPTY: InvoiceSettingsView = {
  supplierName: "",
  supplierAddress: "",
  companyNumber: "",
  vatRegistered: false,
  vatNumber: null,
  vatRateBps: null,
  updated: null,
};

/**
 * The supplier's invoice details (P2-09; DECISIONS 2 Dec H2 and 3 Dec "P2-09 build" (2)): the legal name, address
 * and company number every invoice carries, and the VAT number and rate when the platform is VAT-registered (VAT
 * lines appear on invoices only then). The admin owner edits them; finance reads them. Every save is audited, and
 * activations and renewals are refused until they are set.
 */
export function InvoiceSettingsCard({
  settings,
  canEdit,
}: {
  settings: InvoiceSettingsView | null;
  canEdit: boolean;
}): React.JSX.Element {
  const s = settings ?? EMPTY;
  const description = settings
    ? `Printed on every invoice. Last saved ${settings.updated ?? "—"}.`
    : "Not set yet: shops can't be activated or renewed until these are saved.";

  return (
    <div id="invoice-details" className="scroll-mt-4">
      <SettingsCard title="Invoice details" description={description} testId="invoice-details">
        {canEdit ? <SettingsForm initial={s} /> : <SettingsRead settings={settings} />}
      </SettingsCard>
    </div>
  );
}

function SettingsRead({ settings }: { settings: InvoiceSettingsView | null }): React.JSX.Element {
  if (!settings) {
    return <p className="text-body text-ink-2">An admin owner sets these.</p>;
  }
  const rows: Array<[string, string]> = [
    ["Company name", settings.supplierName],
    ["Registered address", settings.supplierAddress],
    ["Company number", settings.companyNumber],
    ["VAT registered", settings.vatRegistered ? "Yes" : "No"],
    ...(settings.vatRegistered
      ? ([
          ["VAT number", settings.vatNumber ?? "—"],
          ["VAT rate", `${vatPercentText(settings.vatRateBps)}%`],
        ] as Array<[string, string]>)
      : []),
  ];
  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="invoice-details-read">
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-small text-ink-2">{label}</dt>
          <dd className="text-body [overflow-wrap:anywhere] whitespace-pre-line">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SettingsForm({ initial }: { initial: InvoiceSettingsView }): React.JSX.Element {
  const router = useRouter();
  const formId = useId();
  const hydrated = useHydrated();
  const [name, setName] = useState(initial.supplierName);
  const [address, setAddress] = useState(initial.supplierAddress);
  const [company, setCompany] = useState(initial.companyNumber);
  const [vat, setVat] = useState(initial.vatRegistered);
  const [vatNumber, setVatNumber] = useState(initial.vatNumber ?? "");
  const [rate, setRate] = useState(vatPercentText(initial.vatRateBps) || "20");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);

  async function save(): Promise<void> {
    const vatRateBps = vat ? parseVatPercent(rate) : null;
    if (vat && vatRateBps === null) {
      setErrors({ vatRateBps: "Enter the VAT rate as a percentage, like 20." });
      setTries((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const res = await saveInvoiceSettingsAction({
        supplierName: name,
        supplierAddress: address,
        companyNumber: company,
        vatRegistered: vat,
        vatNumber: vat ? vatNumber : null,
        vatRateBps,
      });
      if (!res.ok) {
        const f = res.error.fieldErrors ?? {};
        setErrors(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[0]])));
        setFormError(Object.keys(f).length > 0 ? null : res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setErrors({});
      setFormError(null);
      toast("Invoice details saved.", "success");
      router.refresh();
    } catch {
      // Offline or a server error (CR-M1): the form keeps its values for a retry.
      setFormError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      id={formId}
      className="flex flex-col gap-4"
      noValidate
      data-testid="invoice-details-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      {/* Disabled until hydrated (KI-137): text typed into the server HTML would be wiped by hydration. */}
      <fieldset
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        className="contents"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            label="Company name"
            autoComplete="organization"
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            error={errors["supplierName"]}
            errorKey={tries}
            data-testid="invoice-supplier-name"
          />
          <TextField
            label="Company number"
            autoComplete="off"
            maxLength={8}
            value={company}
            onChange={(e) => {
              setCompany(e.target.value);
            }}
            error={errors["companyNumber"]}
            errorKey={tries}
            data-testid="invoice-company-number"
          />
        </div>
        <TextArea
          label="Registered address"
          rows={3}
          maxLength={400}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
          }}
          error={errors["supplierAddress"]}
          errorKey={tries}
          data-testid="invoice-supplier-address"
        />
        <Switch
          checked={vat}
          onCheckedChange={setVat}
          label="VAT registered"
          description="Invoices show the VAT number, rate and VAT amount only when this is on."
        />
        {vat ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField
              label="VAT number"
              autoComplete="off"
              maxLength={20}
              value={vatNumber}
              onChange={(e) => {
                setVatNumber(e.target.value);
              }}
              error={errors["vatNumber"]}
              errorKey={tries}
              data-testid="invoice-vat-number"
            />
            <TextField
              label="VAT rate (%)"
              inputMode="decimal"
              autoComplete="off"
              value={rate}
              onChange={(e) => {
                setRate(e.target.value);
              }}
              error={errors["vatRateBps"]}
              errorKey={tries}
              data-testid="invoice-vat-rate"
            />
          </div>
        ) : null}
        {formError ? (
          <p role="alert" className="text-small text-danger">
            {formError}
          </p>
        ) : null}
        <div>
          <Button type="submit" size={46} loading={busy} data-testid="invoice-details-save">
            Save invoice details
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
