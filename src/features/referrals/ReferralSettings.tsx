"use client";

import { UserPlus } from "lucide-react";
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
import { REFERRAL_BONUS_MAX, REFERRAL_BONUS_MIN } from "@/lib/referral-invite";
import { useHydrated } from "@/lib/use-hydrated";
import { saveReferralSettingsAction } from "./actions";
import { parseBonusField } from "./view";

const DEFAULT_BONUS = "50";

/**
 * Refer a friend on the Loyalty programme page (P3-11, PRODUCT §10, §14; owner only, as the page): on or off, and the
 * gold each side gets (1–1,000) on the friend's first approved visit. The value in force at each approval applies: a
 * change never touches a referral already paid. Read-only while the plan pauses changes (P2-10). Extended from the
 * reference with the page's own Card, Switch and TextField.
 */
export function ReferralSettings({
  shopId,
  bonusGold,
  planLock = null,
}: {
  shopId: string;
  /** The saved bonus, or null when referrals are off. */
  bonusGold: number | null;
  planLock?: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [on, setOn] = useState(bonusGold !== null);
  const [text, setText] = useState(bonusGold === null ? DEFAULT_BONUS : String(bonusGold));
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const parsed = parseBonusField(on, text);
  const dirty = parsed.ok ? parsed.bonusGold !== bonusGold : true;

  async function save(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    setSignIn(false);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    const res = await withNetworkGuard(() =>
      // The value this page was opened on: a save over a newer one (another tab) is refused (QA Q4).
      saveReferralSettingsAction({ shopId, bonusGold: parsed.bonusGold, baseBonusGold: bonusGold }),
    );
    inFlight.current = false;
    setSaving(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    if (!res.value.ok) {
      const { error: err } = res.value;
      const field = err.fieldErrors?.bonusGold?.[0];
      if (field) setError(field);
      else setFormError(err.message);
      setSignIn(err.code === "UNAUTHENTICATED");
      return;
    }
    toast(
      res.value.data.bonusGold === null
        ? "Referrals turned off."
        : "Referral bonus saved. It applies from the next approval.",
      "success",
    );
    router.refresh();
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      noValidate
      aria-labelledby="referral-settings-title"
      data-testid="referral-settings"
    >
      <PlanLock reason={planLock}>
        <fieldset disabled={!hydrated} className="contents">
          <Card className="flex flex-col gap-4 p-4 md:p-6">
            <div className="flex flex-col gap-1">
              <h2 id="referral-settings-title" className="text-h3 flex items-center gap-2">
                <UserPlus aria-hidden="true" className="size-5" strokeWidth={1.5} />
                Refer a friend
              </h2>
              <p className="text-small text-ink-2">
                Members share an invite link. When a friend who joins with it has their first visit
                approved, you give both of them bonus gold. A member gets at most 10 referral
                bonuses a month; their friends always get theirs.
              </p>
            </div>
            <Switch
              label="Referral bonus"
              description="Off: no bonus is paid and members don't see their invite card."
              checked={on}
              onCheckedChange={(next) => {
                setOn(next);
                setError(null);
              }}
            />
            {on ? (
              <TextField
                label="Gold for each person"
                hint={`${REFERRAL_BONUS_MIN.toLocaleString("en-GB")}–${REFERRAL_BONUS_MAX.toLocaleString("en-GB")}. Applies from the next approval.`}
                inputMode="numeric"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setError(null);
                }}
                error={error ?? undefined}
                data-testid="referral-bonus"
              />
            ) : null}
            {formError ? (
              <p role="alert" className="text-small text-danger">
                {formError}
                {signIn ? (
                  <>
                    {" "}
                    <SignInAgain base="/staff/sign-in" testId="referral-sign-in" />
                  </>
                ) : null}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                loading={saving}
                disabled={!dirty || saving}
                data-testid="referral-save"
              >
                Save referrals
              </Button>
            </div>
          </Card>
        </fieldset>
      </PlanLock>
    </form>
  );
}
