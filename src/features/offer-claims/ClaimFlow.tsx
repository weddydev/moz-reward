"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { CodeDigits } from "@/components/ui/CodeDigits";
import { toast } from "@/components/ui/Toast";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { callAction } from "@/features/offers/call-action";
import { endLabel } from "@/features/offers/when";
import { useCodeFlow } from "@/features/rewards/use-code-flow";
import { haptic } from "@/lib/haptics";
import { reducedMotionNow } from "@/lib/motion/anim";
import type { ClaimStep } from "@/lib/offers/claims";
import { useHydrated } from "@/lib/use-hydrated";
import { claimOfferAction, showClaimCodeAction, skipPrivateOfferAction } from "./actions";
import "./claims.css";

const USED = "Used. Enjoy your offer.";
const CLOSED_STEPS: Partial<Record<ClaimStep["kind"], string>> = {
  used: "You've used this offer.",
  "all-claimed": "All claimed. This offer has run out.",
  paused: "This shop isn't taking claims at the moment.",
};

/**
 * Claiming an offer (P3-06, PRODUCT §8): Claim (or Show code for an unused claim), then the code with the member ID the
 * team asks for first. The code is shown once and lives until the offer ends; Show code replaces it. The card stays on
 * screen while the page refreshes around it, so its own state wins over `step`.
 */
export function ClaimFlow({
  offerId,
  step,
  memberId,
  shopName,
  shopCode,
  country,
  privateOffer = false,
}: {
  offerId: string;
  step: ClaimStep;
  memberId: string | null;
  shopName: string;
  /** For "Join to claim"; a claim already in the list never needs it. */
  shopCode?: string;
  /** DI-03: the shop's country: "Valid until" is on its clock (none: the UK). */
  country?: string | undefined;
  /** Accept and Skip instead of Claim. */
  privateOffer?: boolean;
}): React.JSX.Element | null {
  const router = useRouter();
  const hydrated = useHydrated(); // a press before React owns the button would be lost (slow 3G)
  const [claimed, setClaimed] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const claimId = claimed ?? (step.kind === "show" ? step.claimId : null);
  const { state, root, request } = useCodeFlow(
    async () => {
      const res = await (claimId
        ? showClaimCodeAction({ claimId })
        : claimOfferAction({ offerId }));
      if (res.ok) setClaimed(res.data.claimId);
      // Claimed or used on another device, run out, or removed while open: the page catches up.
      else if (res.error.code === "CONFLICT" || res.error.code === "NOT_FOUND") router.refresh();
      return res;
    },
    () => {
      haptic("reward");
    },
  );

  // The card is taller than the button it replaces: on a phone it would open behind the dock.
  const codeId = state.kind === "code" ? state.code.codeId : null;
  useEffect(() => {
    if (!codeId) return;
    root.current
      ?.querySelector("[data-testid=claim-card]")
      ?.scrollIntoView({ block: "center", behavior: reducedMotionNow() ? "auto" : "smooth" });
  }, [codeId, root]);

  const said =
    state.kind === "code"
      ? state.expired
        ? "This code was replaced. Show a new one."
        : `Your code is ${state.code.code.split("").join(" ")}. Show it to the team.`
      : state.kind === "redeemed"
        ? USED
        : "";

  const skip = async (): Promise<void> => {
    setSkipping(true);
    const res = await callAction(() => skipPrivateOfferAction({ offerId }));
    setSkipping(false);
    if (!res.ok) {
      toast(res.error.message, "error");
      return;
    }
    toast("Offer skipped");
    router.refresh();
  };

  return (
    <div ref={root} className="contents">
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-testid="claim-live">
        {said}
      </p>
      {slot()}
    </div>
  );

  function slot(): React.JSX.Element {
    if (state.kind === "redeemed") {
      return (
        <p className="m-note" data-testid="claim-used" data-focus-target tabIndex={-1}>
          {USED}
        </p>
      );
    }
    if (state.kind === "code" && !state.expired) {
      const { code } = state;
      return (
        <div className="m-reward-card" data-testid="claim-card" data-focus-target="" tabIndex={-1}>
          <div>
            <p className="m-claim-title">Show this to the team at {shopName}</p>
            {memberId ? (
              <p className="m-claim-id">
                Member ID <span data-testid="claim-member-id">{memberId}</span>
              </p>
            ) : null}
          </div>
          <CodeDigits code={code.code} label="Offer code" />
          <p>Works once. Valid until {endLabel(new Date(code.expiresAt), country)}.</p>
        </div>
      );
    }
    const closed = claimId || state.kind === "pending" ? undefined : CLOSED_STEPS[step.kind];
    if (closed) {
      return (
        <p className="m-note" data-testid="claim-closed" data-step={step.kind}>
          {closed}
        </p>
      );
    }
    if (step.kind === "join" && !claimId) {
      return (
        <TransitionLink
          href={`/s/${shopCode ?? ""}?join=1`}
          prefetch={false}
          className={buttonClasses({ block: true })}
          data-testid="offer-join"
        >
          Join {shopName} to claim
        </TransitionLink>
      );
    }
    const busy = state.kind === "pending";
    const label = claimId ? "Show code" : privateOffer ? "Accept" : "Claim offer";
    return (
      <div
        className="flex flex-col gap-2"
        data-testid="claim-flow"
        data-hydrating={hydrated ? undefined : ""}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            data-focus-target=""
            className="min-w-0 flex-1"
            loading={busy}
            disabled={busy || skipping || !hydrated}
            onClick={(e) => {
              request(e.currentTarget, e);
              return false; // sparks only, as Redeem
            }}
            data-testid="claim-button"
          >
            {label}
          </Button>
          {privateOffer && !claimId ? (
            <Button
              variant="ghost"
              loading={skipping}
              disabled={busy || skipping || !hydrated}
              onClick={() => void skip()}
              data-testid="claim-skip"
            >
              Skip
            </Button>
          ) : null}
        </div>
        {state.kind === "error" ? (
          <p role="alert" className="text-small text-danger" data-testid="claim-error">
            {state.message}
            {state.signIn ? (
              <>
                {" "}
                <SignInAgain base="/sign-in" testId="claim-sign-in" />
              </>
            ) : null}
          </p>
        ) : null}
        {state.kind === "code" ? (
          <p className="text-small text-ink-2" data-testid="claim-replaced">
            This code was replaced. Show a new one.
          </p>
        ) : null}
      </div>
    );
  }
}
