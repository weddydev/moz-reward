"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { confirmClaimAction } from "@/features/offer-claims/actions";
import { normaliseMemberId } from "@/lib/code-format";
import { haptic } from "@/lib/haptics";
import { reducedMotionNow } from "@/lib/motion/anim";
import { useHydrated } from "@/lib/use-hydrated";
import { confirmRedeemCodeAction } from "./actions";

export type CodeKind = "reward" | "offer";

type Outcome =
  | { kind: "done"; text: string }
  | { kind: "error"; field: "member" | "code"; message: string; signIn?: boolean }
  | null;

/**
 * The team types a customer's 6-character code and confirms it (PRODUCT §6, §8). One confirm works once: the server
 * decides. An offer's code also needs the member ID on the customer's card (plan P3-06 §2), unless the scanner already
 * knows the member. Codes are taken in any case, with or without a space or dash; wrong ones count towards the shop's
 * and the team member's limits (SECURITY §6).
 */
export function ConfirmCodeForm({
  shopId,
  kind,
  memberId: known,
}: {
  shopId: string;
  kind: CodeKind;
  /** The scanned member: no field then. */
  memberId?: string;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [typedMember, setTypedMember] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [tries, setTries] = useState(0);
  const codeField = useRef<HTMLInputElement>(null);
  const memberField = useRef<HTMLInputElement>(null);
  const answer = useRef<HTMLParagraphElement>(null);
  // Typed before React owns the field, a code would be reset by hydration (KI-20): the fields and Confirm wait.
  const hydrated = useHydrated();
  const asksMember = kind === "offer" && known === undefined;

  // On a phone the answer ("check their ID" too) would sit behind the dock: `scroll-mb` keeps it clear of it.
  useEffect(() => {
    if (outcome?.kind === "done")
      answer.current?.scrollIntoView({
        block: "nearest",
        behavior: reducedMotionNow() ? "auto" : "smooth",
      });
  }, [outcome]);

  const refuse = (field: "member" | "code", message: string, signIn = false): void => {
    setOutcome({ kind: "error", field, message, signIn });
    setTries((n) => n + 1);
    (field === "member" ? memberField : codeField).current?.focus();
  };

  const confirm = async (): Promise<
    { ok: true; text: string } | { ok: false; message: string; signIn: boolean }
  > => {
    const refusal = (error: { code: string; message: string }) => ({
      ok: false as const,
      message: error.message,
      signIn: error.code === "UNAUTHENTICATED",
    });
    if (kind === "reward") {
      const res = await confirmRedeemCodeAction({ shopId, code });
      return res.ok
        ? { ok: true, text: `Redeemed: ${res.data.rewardLabel}. Hand it over.` }
        : refusal(res.error);
    }
    const res = await confirmClaimAction({ shopId, memberId: known ?? typedMember, code });
    if (!res.ok) return refusal(res.error);
    const check = res.data.ageRestricted
      ? " 18+ offer: check their ID before you hand it over."
      : "";
    return { ok: true, text: `Offer used: ${res.data.title}.${check}` };
  };

  const submit = async (e: React.SubmitEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    if (asksMember && !normaliseMemberId(typedMember)) {
      refuse("member", "Enter the member ID on the customer's screen, like K7Q-42M.");
      return;
    }
    if (code.replace(/[\s-]/g, "").length !== 6) {
      refuse("code", "Enter the 6-character code on the customer's screen.");
      return;
    }
    setBusy(true);
    // No connection: an error with the fields kept, never a Confirm that spins for ever (code review M5).
    const res = await confirm().catch(() => ({
      ok: false as const,
      message: "No connection. Try again.",
      signIn: false,
    }));
    setBusy(false);
    if (!res.ok) {
      refuse("code", res.message, res.signIn);
      return;
    }
    setOutcome({ kind: "done", text: res.text });
    setCode("");
    setTypedMember("");
    haptic("reward");
  };

  const errorFor = (field: "member" | "code"): string | undefined =>
    outcome?.kind === "error" && outcome.field === field ? outcome.message : undefined;
  const clearDone = (): void => {
    if (outcome?.kind === "done") setOutcome(null);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* The 46 px Confirm centred on the 58 px field, not on its hint; the fields sized for what they hold. */}
      <form
        className="flex flex-wrap items-start gap-3"
        onSubmit={(e) => void submit(e)}
        noValidate
      >
        {asksMember ? (
          <TextField
            ref={memberField}
            label="Member ID"
            hint="Above the code, like K7Q-42M."
            className="max-w-xs min-w-0 flex-1 basis-40"
            value={typedMember}
            maxLength={9}
            disabled={!hydrated}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onChange={(e) => {
              setTypedMember(e.target.value.toUpperCase());
              clearDone();
            }}
            error={errorFor("member")}
            errorKey={tries}
            data-testid="redeem-confirm-member"
          />
        ) : null}
        <TextField
          ref={codeField}
          label="Customer's code"
          hint="6 characters, on the customer's screen."
          className="max-w-xs min-w-0 flex-1 basis-48"
          value={code}
          maxLength={9}
          disabled={!hydrated}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode="text"
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            clearDone();
          }}
          error={errorFor("code")}
          errorKey={tries}
          data-testid="redeem-confirm-code"
        />
        <Button
          type="submit"
          size={46}
          loading={busy}
          disabled={!hydrated}
          className="mt-1.5"
          data-testid="redeem-confirm-submit"
        >
          Confirm
        </Button>
      </form>
      {outcome?.kind === "done" ? (
        <p
          ref={answer}
          role="status"
          className="text-small text-success scroll-mb-36 font-semibold"
          data-testid="redeem-confirmed"
        >
          {outcome.text}
        </p>
      ) : null}
      {outcome?.kind === "error" && outcome.signIn ? (
        <p className="text-small">
          <SignInAgain base="/staff/sign-in" testId="redeem-confirm-sign-in" />
        </p>
      ) : null}
    </div>
  );
}
