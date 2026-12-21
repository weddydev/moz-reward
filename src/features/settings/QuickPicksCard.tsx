"use client";

import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { parsePounds } from "@/features/requests/view";
import { type Currency, CURRENCY_INFO } from "@/lib/money";
import { QUICK_PICKS, type QuickPick } from "@/lib/requests";
import { saveQuickPicksAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

type Row = { key: number; label: string; price: string };

const priceText = (pence: number | null): string =>
  pence === null ? "" : (pence / 100).toFixed(2);

/**
 * Item quick-picks (P2-02's approve form offers them as one-tap items, PRODUCT §14): up to 8, each a name and an
 * optional price. A price that isn't an amount is caught here; every other rule is the server's.
 */
export function QuickPicksCard({
  shopId,
  initial,
  currency = "GBP",
}: {
  shopId: string;
  initial: QuickPick[];
  /** DI-03: the shop's currency, from its row. */
  currency?: Currency;
}): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>(() =>
    initial.map((p, i) => ({ key: i, label: p.label, price: priceText(p.pricePence) })),
  );
  const [nextKey, setNextKey] = useState(initial.length);
  const [priceErrors, setPriceErrors] = useState<Record<number, string>>({});
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  const listError = useId();

  const update = (key: number, patch: Partial<Row>): void => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    clearError("picks");
  };

  async function onSave(): Promise<unknown> {
    const parsed = rows.map((r) => ({ r, p: parsePounds(r.price, currency) }));
    const bad: Record<number, string> = {};
    for (const { r, p } of parsed) if (!p.ok) bad[r.key] = p.message;
    setPriceErrors(bad);
    if (Object.keys(bad).length > 0) return false;
    const picks = parsed.map(({ r, p }) => ({
      label: r.label,
      pricePence: p.ok ? p.pence : null,
    }));
    return save(() => saveQuickPicksAction({ shopId, picks }), "Quick picks saved.");
  }

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Quick picks"
      description="Items your team can add to a visit with one tap. A price is optional."
      testId="settings-quick-picks"
      footer={
        <>
          <Button
            variant="orbit"
            size={46}
            celebrate={false}
            icon={<Icon icon={Plus} size={16} />}
            disabled={rows.length >= QUICK_PICKS.max}
            onClick={() => {
              setRows((rs) => [...rs, { key: nextKey, label: "", price: "" }]);
              setNextKey((k) => k + 1);
            }}
            data-testid="settings-quick-pick-add"
          >
            Add item
          </Button>
          <Button
            size={46}
            loading={busy}
            resultLabel="Saved"
            onClick={onSave}
            data-testid="settings-quick-picks-save"
          >
            Save quick picks
          </Button>
        </>
      }
    >
      {rows.length === 0 ? (
        <p className="text-body text-ink-2">No quick picks yet.</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="settings-quick-pick-list">
          {rows.map((r, i) => (
            <li key={r.key} className="flex flex-wrap items-start gap-3 sm:flex-nowrap">
              <TextField
                className="w-full sm:w-auto sm:min-w-0 sm:flex-1"
                label={`Item ${String(i + 1)}`}
                value={r.label}
                maxLength={QUICK_PICKS.labelMax}
                aria-invalid={errors["picks"] && r.label.trim() === "" ? true : undefined}
                aria-describedby={errors["picks"] ? listError : undefined}
                onChange={(e) => {
                  update(r.key, { label: e.target.value });
                }}
              />
              <TextField
                // DI-03: "Price (SAR)" is wider than "Price (£)"; a UK shop's field keeps its width.
                className={currency === "GBP" ? "w-32 shrink-0" : "w-40 shrink-0"}
                label={`Price (${CURRENCY_INFO[currency].sign})`}
                inputMode="decimal"
                value={r.price}
                error={priceErrors[r.key]}
                errorKey={attempt}
                onChange={(e) => {
                  update(r.key, { price: e.target.value });
                  setPriceErrors(({ [r.key]: _gone, ...rest }) => rest);
                }}
              />
              <IconButton
                className="mt-0.5"
                label={`Remove item ${String(i + 1)}`}
                icon={Trash2}
                onClick={() => {
                  setRows((rs) => rs.filter((x) => x.key !== r.key));
                  clearError("picks");
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {errors["picks"] ? (
        <p
          id={listError}
          role="alert"
          className="text-small text-danger"
          data-testid="settings-quick-picks-error"
        >
          {errors["picks"]}
        </p>
      ) : null}
      <p className="text-small text-ink-2">
        {rows.length} of {QUICK_PICKS.max} items.
      </p>
    </SettingsCard>
  );
}
