"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { setFeatureFlag } from "@/features/flags/actions";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { REVIEW_HELP_DAILY_MESSAGE, textToReviewHelpDaily } from "@/lib/review-help";
import { useHydrated } from "@/lib/use-hydrated";
import { setReviewHelpDailyAction } from "./review-help-actions";

/**
 * "Review help" on Content settings (C-205; P3-02b). The admin owner switches it on or off (`setFeatureFlag`, audited)
 * and sets the drafts per customer per day (1–20, audited). A moderator sees both read-only; the server decides who
 * may edit (`readReviewHelpCard`).
 */

const perDay = (n: number): string =>
  `${String(n)} ${n === 1 ? "draft" : "drafts"} per customer a day`;

export function ReviewHelpCard({
  card,
}: {
  card: { enabled: boolean; perUser: number; stored: boolean; editable: boolean };
}): React.JSX.Element {
  const router = useRouter();
  // The fields stay disabled until React owns them, so nothing typed before hydration is lost (KI-20).
  const hydrated = useHydrated();
  const [enabled, setEnabled] = useState(card.enabled);
  const [switching, setSwitching] = useState(false);
  const [text, setText] = useState(String(card.perUser));
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [saving, setSaving] = useState(false);

  const description = (
    <>
      Customers confirmed 18 or over can ask for a suggested draft built only from what they chose
      and wrote. Nothing is sent outside Moz Rewards. Now:{" "}
      <strong data-testid="review-help-state">{enabled ? "on" : "off"}</strong>,{" "}
      <strong data-testid="review-help-daily">{perDay(card.perUser)}</strong>
      {card.stored ? "" : " (the default)"}.
    </>
  );

  if (!card.editable) {
    return (
      <SettingsCard title="Review help" description={description} testId="review-help-card">
        <p className="text-small text-ink-2" data-testid="review-help-read-only">
          Only an admin owner can change this.
        </p>
      </SettingsCard>
    );
  }

  async function toggle(on: boolean): Promise<void> {
    setSwitching(true);
    setEnabled(on);
    try {
      const res = await setFeatureFlag({ key: "ai_review_help", enabled: on });
      if (!res.ok) {
        setEnabled(!on);
        toast(res.error.message, "error");
        return;
      }
      toast(on ? "Review help is on." : "Review help is off.", "success");
      router.refresh();
    } catch {
      // Offline or a server error: the switch goes back to what is stored.
      setEnabled(!on);
      toast(networkErrorMessage(), "error");
    } finally {
      setSwitching(false);
    }
  }

  async function save(): Promise<void> {
    const perUser = textToReviewHelpDaily(text);
    if (perUser === null) {
      setError(REVIEW_HELP_DAILY_MESSAGE);
      setTries((n) => n + 1);
      return;
    }
    setError(undefined);
    if (perUser === card.perUser && card.stored) {
      toast("That's the number already.", "info");
      return;
    }
    setSaving(true);
    try {
      const res = await setReviewHelpDailyAction({ perUser });
      if (res.ok) {
        toast(`Review help set to ${perDay(res.data.to)}.`, "success");
        router.refresh();
        return;
      }
      const field = res.error.fieldErrors?.["perUser"]?.[0];
      if (field) {
        setError(field);
        setTries((n) => n + 1);
        return;
      }
      toast(res.error.message, "error");
    } catch {
      // Offline or a server error: the field keeps its value for a retry.
      setError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsCard
      title="Review help"
      description={description}
      testId="review-help-card"
      footer={
        <Button
          type="submit"
          form="review-help-form"
          disabled={!hydrated}
          loading={saving}
          data-testid="review-help-save"
        >
          Save number
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Switch
          label="Review help on"
          description="Shows “Help me write it” in the review sheet, identical whatever the score."
          checked={enabled}
          disabled={switching}
          onCheckedChange={(on) => void toggle(on)}
        />
        <form
          id="review-help-form"
          noValidate
          data-hydrating={hydrated ? undefined : ""}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <TextField
            label="Drafts a day"
            hint="Per customer, 1 to 20. Counted per UK day."
            inputMode="numeric"
            autoComplete="off"
            disabled={!hydrated}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
            error={error}
            errorKey={tries}
            data-testid="review-help-per-user"
          />
        </form>
      </div>
    </SettingsCard>
  );
}
