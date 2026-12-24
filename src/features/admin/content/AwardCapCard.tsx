"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { SettingsCard } from "@/features/settings/SettingsCard";
import {
  AWARD_CAP_MESSAGES,
  type AwardCap,
  awardCapAbroad,
  poundsToCapPence,
  textToCapGold,
} from "@/lib/award-cap";
import { useHydrated } from "@/lib/use-hydrated";
import { StepUpDialog } from "../StepUpDialog";
import { setAwardCapAction, stepUpForAwardCapAction } from "./actions";

/**
 * "Platform cap per award" on Content settings (C-97; PRODUCT §5; P2-15 plan §5, §10). The admin owner edits it: the
 * form checks the bounds (the same as the server's and `award_cap()`'s), then asks for a fresh authenticator code
 * bound to the new values (design check LOW 1) and saves. A moderator sees the value read-only.
 */

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
/** "SAR 2,500, ₹50,000 or PKR 100,000". */
const OR = new Intl.ListFormat("en-GB", { type: "disjunction" });
const whole = new Intl.NumberFormat("en-GB");

export const capText = (cap: AwardCap): string =>
  `${money.format(cap.pence / 100)} and ${whole.format(cap.gold)} gold`;

type Errors = { pence?: string; gold?: string };

export function AwardCapCard({
  cap,
  editable,
}: {
  cap: AwardCap & { stored: boolean };
  editable: boolean;
}): React.JSX.Element {
  const router = useRouter();
  // The fields stay disabled until React owns them, so nothing typed before hydration is lost (KI-20).
  const hydrated = useHydrated();
  const [pounds, setPounds] = useState((cap.pence / 100).toFixed(2));
  const [gold, setGold] = useState(String(cap.gold));
  const [errors, setErrors] = useState<Errors>({});
  const [tries, setTries] = useState(0);
  const [pending, setPending] = useState<AwardCap | null>(null);

  const description = (
    <>
      The most one approval may carry, in money spent and gold, for every shop. Now:{" "}
      <strong data-testid="award-cap-value">{capText(cap)}</strong>
      {cap.stored ? "" : " (the default)"}. For a shop outside the UK the money part is{" "}
      <span data-testid="award-cap-abroad">{OR.format(awardCapAbroad(cap.pence))}</span>; the gold
      is the same.
    </>
  );

  if (!editable) {
    return (
      <SettingsCard title="Platform cap per award" description={description} testId="award-cap">
        <p className="text-small text-ink-2" data-testid="award-cap-read-only">
          Only an admin owner can change this.
        </p>
      </SettingsCard>
    );
  }

  function review(): void {
    const pence = poundsToCapPence(pounds);
    const g = textToCapGold(gold);
    const next: Errors = {
      ...(pence === null ? { pence: AWARD_CAP_MESSAGES.pence } : {}),
      ...(g === null ? { gold: AWARD_CAP_MESSAGES.gold } : {}),
    };
    setErrors(next);
    if (pence === null || g === null) {
      setTries((n) => n + 1);
      return;
    }
    if (pence === cap.pence && g === cap.gold && cap.stored) {
      toast("That's the cap already.", "info");
      return;
    }
    setPending({ pence, gold: g });
  }

  async function save(value: AwardCap): Promise<void> {
    const res = await setAwardCapAction(value);
    setPending(null);
    if (res.ok) {
      toast(`Platform cap set to ${capText(res.data.to)} per award.`, "success");
      router.refresh();
      return;
    }
    const field = res.error.fieldErrors;
    if (field?.["pence"]?.[0] || field?.["gold"]?.[0]) {
      setErrors({
        ...(field["pence"]?.[0] ? { pence: field["pence"][0] } : {}),
        ...(field["gold"]?.[0] ? { gold: field["gold"][0] } : {}),
      });
      setTries((n) => n + 1);
      return;
    }
    toast(res.error.message, "error");
  }

  return (
    <SettingsCard
      title="Platform cap per award"
      description={description}
      testId="award-cap"
      footer={
        <Button
          type="submit"
          form="award-cap-form"
          disabled={!hydrated}
          data-testid="award-cap-save"
        >
          Save cap
        </Button>
      }
    >
      <form
        id="award-cap-form"
        noValidate
        data-hydrating={hydrated ? undefined : ""}
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          review();
        }}
      >
        <TextField
          label="Money spent (£)"
          hint="£1.00 to £100,000.00"
          inputMode="decimal"
          autoComplete="off"
          disabled={!hydrated}
          value={pounds}
          onChange={(e) => {
            setPounds(e.target.value);
          }}
          error={errors.pence}
          errorKey={tries}
          data-testid="award-cap-pence"
        />
        <TextField
          label="Gold"
          hint="1 to 100,000"
          inputMode="numeric"
          autoComplete="off"
          disabled={!hydrated}
          value={gold}
          onChange={(e) => {
            setGold(e.target.value);
          }}
          error={errors.gold}
          errorKey={tries}
          data-testid="award-cap-gold"
        />
      </form>
      <StepUpDialog
        open={pending !== null}
        description={
          pending
            ? `Every shop's awards will be capped at ${capText(pending)}. Enter the code from your authenticator app.`
            : ""
        }
        confirm="Confirm and save"
        testId="award-cap-step-up"
        verify={(proof) =>
          stepUpForAwardCapAction({
            ...proof,
            pence: pending?.pence ?? 0,
            gold: pending?.gold ?? 0,
          })
        }
        onClose={() => {
          setPending(null);
        }}
        onConfirmed={async () => {
          if (pending) await save(pending);
        }}
      />
    </SettingsCard>
  );
}
