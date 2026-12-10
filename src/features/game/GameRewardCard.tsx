"use client";

import { Gamepad2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type SyntheticEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { PlanLock } from "@/features/dashboard/PlanLock";
import type { GameRewardSettings } from "@/lib/game/rewards";
import { useHydrated } from "@/lib/use-hydrated";
import { saveGameRewardSettingsAction } from "./actions";
import { parseRewardFields, type RewardBounds, rewardHints } from "./reward-settings";

type FieldErrors = { threshold?: string | undefined; bonusGold?: string | undefined };

/**
 * Stack the Gold rewards on the Loyalty programme page (P4-07, PRODUCT §12, §14; owner only, as the page): on or off,
 * the score a member must reach in one game and the gold it earns, at most once a day per member, inside the
 * platform's bounds. Off by default. Changes apply to games started afterwards (each game keeps its start's values)
 * and are audited by the server. Read-only while the plan pauses changes (P2-10). Built from the page's own Card,
 * Switch and TextField, as the Refer a friend card.
 */
export function GameRewardCard({
  shopId,
  settings,
  planLock = null,
}: {
  shopId: string;
  /** The saved settings (none saved: off with the suggested values) and the platform's bounds. */
  settings: GameRewardSettings & { bounds: RewardBounds };
  planLock?: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const { bounds } = settings;
  const saved: GameRewardSettings = {
    enabled: settings.enabled,
    threshold: settings.threshold,
    bonusGold: settings.bonusGold,
  };
  const [on, setOn] = useState(saved.enabled);
  const [threshold, setThreshold] = useState(String(saved.threshold));
  const [bonus, setBonus] = useState(String(saved.bonusGold));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const parsed = parseRewardFields({ on, threshold, bonus }, bounds, saved);
  const dirty = parsed.ok
    ? parsed.value.enabled !== saved.enabled ||
      parsed.value.threshold !== saved.threshold ||
      parsed.value.bonusGold !== saved.bonusGold
    : true;
  const hints = rewardHints(bounds);

  async function save(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    setSignIn(false);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setErrors({});
    const res = await withNetworkGuard(() =>
      saveGameRewardSettingsAction({ shopId, ...parsed.value }),
    );
    inFlight.current = false;
    setSaving(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    if (!res.value.ok) {
      const { error: err } = res.value;
      const fields: FieldErrors = {
        ...(err.fieldErrors?.threshold?.[0] ? { threshold: err.fieldErrors.threshold[0] } : {}),
        ...(err.fieldErrors?.bonusGold?.[0] ? { bonusGold: err.fieldErrors.bonusGold[0] } : {}),
      };
      if (fields.threshold || fields.bonusGold) setErrors(fields);
      else setFormError(err.message);
      setSignIn(err.code === "UNAUTHENTICATED");
      return;
    }
    toast(
      res.value.data.enabled
        ? "Game rewards saved. They apply to games started from now."
        : "Game rewards turned off.",
      "success",
    );
    router.refresh();
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      noValidate
      aria-labelledby="game-reward-title"
      data-testid="game-reward-settings"
    >
      <PlanLock reason={planLock}>
        <fieldset disabled={!hydrated} className="contents">
          <Card className="flex flex-col gap-4 p-4 md:p-6">
            <div className="flex flex-col gap-1">
              <h2 id="game-reward-title" className="text-h3 flex items-center gap-2">
                <Gamepad2 aria-hidden="true" className="size-5" strokeWidth={1.5} />
                Stack the Gold rewards
              </h2>
              <p className="text-small text-ink-2">
                Members who reach your score in one game of Stack the Gold get a small gold bonus,
                at most once a day at your shop. The game is free to play and the leaderboard has no
                prizes.
              </p>
            </div>
            <Switch
              label="Game rewards"
              description="Off: members can still play for your shop's leaderboard, with no bonus."
              checked={on}
              onCheckedChange={(next) => {
                setOn(next);
                setErrors({});
              }}
            />
            {on ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Score to reach"
                  hint={hints.threshold}
                  inputMode="numeric"
                  value={threshold}
                  onChange={(e) => {
                    setThreshold(e.target.value);
                    setErrors((x) => ({ ...x, threshold: undefined }));
                  }}
                  error={errors.threshold}
                  data-testid="game-reward-threshold"
                />
                <TextField
                  label="Bonus gold"
                  hint={hints.bonusGold}
                  inputMode="numeric"
                  value={bonus}
                  onChange={(e) => {
                    setBonus(e.target.value);
                    setErrors((x) => ({ ...x, bonusGold: undefined }));
                  }}
                  error={errors.bonusGold}
                  data-testid="game-reward-bonus"
                />
              </div>
            ) : null}
            {formError ? (
              <p role="alert" className="text-small text-danger">
                {formError}
                {signIn ? (
                  <>
                    {" "}
                    <SignInAgain base="/staff/sign-in" testId="game-reward-sign-in" />
                  </>
                ) : null}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                loading={saving}
                disabled={!dirty || saving}
                data-testid="game-reward-save"
              >
                Save game rewards
              </Button>
            </div>
          </Card>
        </fieldset>
      </PlanLock>
    </form>
  );
}
