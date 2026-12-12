"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { SettingsCard } from "@/features/settings/SettingsCard";
import type { GamePlatformSettings } from "@/lib/game/rewards";
import { useHydrated } from "@/lib/use-hydrated";
import { GAME_FIELD_BOUNDS, type GameField, parseGameFields } from "./content-editor-model";
import { saveGamePlatformSettingsAction } from "./settings-actions";
import { SaveProblems, useVersionedSave } from "./use-versioned-save";

/**
 * Stack the Gold on Content settings (P4-09 plan §5; PRODUCT §12): the platform's four numbers every shop's game
 * rewards work within. The admin owner edits them (no step-up, NOTE 14); a moderator sees them read-only. They apply to
 * the next game started, without a deploy; a shop's settings outside new bounds are clamped where they are used.
 */

const whole = new Intl.NumberFormat("en-GB");

const FIELDS: readonly { key: GameField; label: string; hint: string; unit: string }[] = [
  {
    key: "eligiblePlaysPerDay",
    label: "Earning plays a day",
    hint: "Per customer per shop. Further plays are practice.",
    unit: "plays a day",
  },
  {
    key: "bonusMaxGold",
    label: "Largest bonus",
    hint: "The most gold a shop can offer for its score.",
    unit: "gold",
  },
  {
    key: "thresholdMin",
    label: "Lowest threshold",
    hint: "The lowest score a shop can ask for.",
    unit: "points",
  },
  {
    key: "thresholdMax",
    label: "Highest threshold",
    hint: "The highest score a shop can ask for.",
    unit: "points",
  },
];

const bounds = (key: GameField): string =>
  `${whole.format(GAME_FIELD_BOUNDS[key].min)} to ${whole.format(GAME_FIELD_BOUNDS[key].max)}.`;

export function GameSettingsCard({
  settings,
  version,
  editable,
}: {
  settings: GamePlatformSettings;
  version: string;
  editable: boolean;
}): React.JSX.Element {
  const hydrated = useHydrated();
  const [fields, setFields] = useState<Record<GameField, string>>(() => ({
    eligiblePlaysPerDay: String(settings.eligiblePlaysPerDay),
    bonusMaxGold: String(settings.bonusMaxGold),
    thresholdMin: String(settings.thresholdMin),
    thresholdMax: String(settings.thresholdMax),
  }));
  const [errors, setErrors] = useState<Partial<Record<GameField, string>>>({});
  const [tries, setTries] = useState(0);
  const { saving, conflict, error, save, clearError } = useVersionedSave(version);
  const description =
    "The bounds every shop's Stack the Gold rewards work within. They apply to the next game started.";

  if (!editable) {
    return (
      <SettingsCard title="Stack the Gold" description={description} testId="content-game">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="content-game-values">
          {FIELDS.map((f) => (
            <div key={f.key} className="flex flex-col">
              <dt className="text-small text-ink-2">{f.label}</dt>
              <dd className="text-body font-semibold" data-testid={`content-game-${f.key}`}>
                {whole.format(settings[f.key])} {f.unit}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-small text-ink-2" data-testid="content-game-read-only">
          Only an admin owner can change these.
        </p>
      </SettingsCard>
    );
  }

  async function submit(): Promise<void> {
    clearError();
    const parsed = parseGameFields(fields);
    setErrors(parsed.errors);
    if (!parsed.value) {
      setTries((t) => t + 1);
      return;
    }
    const value = parsed.value;
    if (FIELDS.every((f) => value[f.key] === settings[f.key])) {
      toast("Nothing has changed.", "info");
      return;
    }
    await save(
      (base) => saveGamePlatformSettingsAction({ settings: value, baseUpdatedAt: base ?? version }),
      "Stack the Gold settings saved.",
    );
  }

  return (
    <SettingsCard
      title="Stack the Gold"
      description={description}
      testId="content-game"
      footer={
        <Button
          type="submit"
          form="content-game-form"
          disabled={!hydrated}
          loading={saving}
          celebrate={false}
          data-testid="content-game-save"
        >
          Save game settings
        </Button>
      }
    >
      <form
        id="content-game-form"
        noValidate
        className="flex flex-col gap-3"
        data-hydrating={hydrated ? undefined : ""}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <TextField
              key={f.key}
              label={f.label}
              hint={`${f.hint} ${bounds(f.key)}`}
              inputMode="numeric"
              autoComplete="off"
              disabled={!hydrated}
              value={fields[f.key]}
              onChange={(e) => {
                setFields((v) => ({ ...v, [f.key]: e.target.value }));
                setErrors((x) => ({ ...x, [f.key]: undefined }));
              }}
              error={errors[f.key]}
              errorKey={tries}
              data-testid={`content-game-${f.key}`}
            />
          ))}
        </div>
        <SaveProblems conflict={conflict} error={error} testId="content-game" />
      </form>
    </SettingsCard>
  );
}
