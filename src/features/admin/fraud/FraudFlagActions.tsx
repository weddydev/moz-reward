"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage, withNetworkGuard } from "@/features/auth/network";
import type { FraudResolution } from "@/lib/fraud/flags";
import {
  confirmFraudFlagAction,
  contactFraudFlagShopAction,
  dismissFraudFlagAction,
  retryFraudFlagAction,
  reverseFraudFlagAction,
  stepUpForFraudFlagAction,
  suspendFraudFlagCustomerAction,
  suspendFraudFlagStaffAction,
  voidFraudFlagGameAction,
} from "./actions";
import { REVERSAL_REASON_OPTIONS, type ReversalReasonValue } from "./view";
import { type Problem, problemOf, ReasonDialog } from "../ReasonDialog";
import { StepUpDialog } from "../StepUpDialog";

/** What fits this flag and this admin (the server checks each again under the flag's row lock). */
export type FlagActionsAllowed = {
  /** Owner, support, moderator on an open flag. */
  review: boolean;
  reverse: boolean;
  suspendCustomer: boolean;
  suspendStaff: boolean;
  contactShop: boolean;
  voidGameSession: boolean;
  retry: boolean;
};

type Dialog =
  | "dismiss"
  | "confirm"
  | "reverse"
  | "suspend-customer"
  | "suspend-staff"
  | "contact"
  | "void"
  | "step-up"
  | null;

/** The action waiting for its step-up (sent again once the code is confirmed). */
type Pending =
  | { kind: "reverse"; reason: ReversalReasonValue }
  | { kind: "suspend-staff"; note: string }
  | { kind: "retry" };

const NOTE_MAX = 500;
const NOTE_HINT = "Up to 500 characters. It is kept in the audit log.";

type Sent = { ok: true } | { ok: false; code: string; problem: NonNullable<Problem> };

/** One action result as "done" or the problem to show (a call that never arrives: the network message). */
async function send(
  run: () => Promise<
    | { ok: true }
    | {
        ok: false;
        error: {
          code: string;
          message: string;
          fieldErrors?: Record<string, string[] | undefined>;
        };
      }
  >,
): Promise<Sent> {
  const res = await withNetworkGuard(run);
  if (!res.ok)
    return { ok: false, code: "NETWORK", problem: { message: res.message, on: "reason" } };
  if (res.value.ok) return { ok: true };
  const err = res.value.error;
  const field = err.fieldErrors?.["note"]?.[0] ?? err.fieldErrors?.["message"]?.[0];
  return {
    ok: false,
    code: err.code,
    problem: field ? { message: field, on: "reason" } : problemOf(err),
  };
}

/**
 * The fraud flag's actions (P4-08 plan §4, §6; design check M7–M10): the review outcomes (dismiss with a note,
 * confirm) for every monitor role, and the acts for the admin owner and support, each shown only where it fits the
 * flag (reverse on a receipt flag, void on a game flag with a scored session, Retry on `action_failed`). Every
 * action sends the flag id and a note, reason or message only. A reversal and a staff suspension ask for a fresh
 * authenticator code (MFA_REQUIRED → the step-up dialog → the action again). A refusal is shown where it was asked.
 */
export function FraudFlagActions({
  flagId,
  shopName,
  failedResolution,
  allowed,
}: {
  flagId: string;
  shopName: string | null;
  /** What failed (Retry asks for it again). */
  failedResolution: FraudResolution | null;
  allowed: FlagActionsAllowed;
}): React.JSX.Element | null {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState<ReversalReasonValue | "">("");
  const [reverseError, setReverseError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const reverseForm = useId();

  const any = Object.values(allowed).some(Boolean);
  if (!any) return null;

  const close = (): void => {
    setDialog(null);
  };
  const done = (message: string): void => {
    setDialog(null);
    setPending(null);
    toast(message, "success");
    router.refresh();
  };

  /** Sends `p`; MFA_REQUIRED opens the step-up, which sends it again. */
  async function act(p: Pending): Promise<Problem> {
    const sent = await send(() =>
      p.kind === "reverse"
        ? reverseFraudFlagAction({ flagId, reason: p.reason })
        : p.kind === "suspend-staff"
          ? suspendFraudFlagStaffAction({ flagId, ...(p.note ? { note: p.note } : {}) })
          : retryFraudFlagAction({ flagId }),
    );
    if (sent.ok) {
      done(
        p.kind === "reverse"
          ? "Reversal requested. The award is reversed in a moment."
          : p.kind === "suspend-staff"
            ? "Suspension requested. The team member loses access in a moment."
            : failedResolution === "shop_contacted"
              ? "Sending the message again. The shop gets it in a moment."
              : "Sent again. It finishes in a moment.",
      );
      return null;
    }
    if (sent.code === "MFA_REQUIRED") {
      setPending(p);
      setDialog("step-up");
      return null;
    }
    return sent.problem;
  }

  async function submitReverse(): Promise<void> {
    if (reason === "" || busy) return;
    setBusy(true);
    try {
      const problem = await act({ kind: "reverse", reason });
      if (problem) setReverseError(problem.message);
    } catch {
      setReverseError(networkErrorMessage());
    } finally {
      setBusy(false);
    }
  }

  const stepUpPurpose =
    pending?.kind === "suspend-staff" ||
    (pending?.kind === "retry" && failedResolution === "staff_suspension_requested")
      ? "fraud-staff-suspend"
      : "fraud-reverse";

  return (
    <section aria-labelledby="flag-actions" data-testid="fraud-actions">
      <Card className="flex flex-col gap-3 p-5">
        <h2 id="flag-actions" className="text-h3">
          Actions
        </h2>
        {allowed.retry ? (
          <Button
            block
            size={46}
            celebrate={false}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              const problem = await act({ kind: "retry" });
              setBusy(false);
              if (problem) toast(problem.message, "error");
            }}
            data-testid="fraud-retry"
          >
            Retry the action
          </Button>
        ) : null}
        {allowed.reverse ? (
          <Button
            block
            variant="destructive"
            size={46}
            onClick={() => {
              setReverseError(undefined);
              setDialog("reverse");
            }}
            data-testid="fraud-reverse"
          >
            Reverse the award
          </Button>
        ) : null}
        {allowed.voidGameSession ? (
          <Button
            block
            variant="destructive"
            size={46}
            onClick={() => {
              setDialog("void");
            }}
            data-testid="fraud-void"
          >
            Void the game
          </Button>
        ) : null}
        {allowed.suspendCustomer ? (
          <Button
            block
            variant="ghost"
            size={46}
            onClick={() => {
              setDialog("suspend-customer");
            }}
            data-testid="fraud-suspend-customer"
          >
            Suspend the customer
          </Button>
        ) : null}
        {allowed.suspendStaff ? (
          <Button
            block
            variant="ghost"
            size={46}
            onClick={() => {
              setDialog("suspend-staff");
            }}
            data-testid="fraud-suspend-staff"
          >
            Suspend the team member
          </Button>
        ) : null}
        {allowed.contactShop ? (
          <Button
            block
            variant="ghost"
            size={46}
            onClick={() => {
              setDialog("contact");
            }}
            data-testid="fraud-contact"
          >
            Contact the shop
          </Button>
        ) : null}
        {allowed.review ? (
          <>
            <Button
              block
              variant="ghost"
              size={46}
              onClick={() => {
                setDialog("confirm");
              }}
              data-testid="fraud-confirm"
            >
              Confirm, no action
            </Button>
            <Button
              block
              variant="ghost"
              size={46}
              onClick={() => {
                setDialog("dismiss");
              }}
              data-testid="fraud-dismiss"
            >
              Dismiss
            </Button>
          </>
        ) : null}
      </Card>

      <ReasonDialog
        open={dialog === "dismiss"}
        title="Dismiss this flag?"
        description="It moves to Dismissed. Say why, so the next admin knows it was checked."
        confirm="Dismiss flag"
        testId="dismiss"
        label="Note"
        min={1}
        max={NOTE_MAX}
        hint={NOTE_HINT}
        onClose={close}
        submit={async (note) => {
          const sent = await send(() => dismissFraudFlagAction({ flagId, note }));
          if (sent.ok) {
            done("Flag dismissed.");
            return null;
          }
          return sent.problem;
        }}
      />
      <ReasonDialog
        open={dialog === "confirm"}
        title="Confirm with no action?"
        description="It moves to Confirmed: the rule was right, and nothing more needs doing."
        confirm="Confirm flag"
        testId="confirm"
        label="Note (optional)"
        min={0}
        max={NOTE_MAX}
        hint={NOTE_HINT}
        onClose={close}
        submit={async (note) => {
          const sent = await send(() =>
            confirmFraudFlagAction({ flagId, ...(note.trim() ? { note } : {}) }),
          );
          if (sent.ok) {
            done("Flag confirmed.");
            return null;
          }
          return sent.problem;
        }}
      />
      <ResponsiveDialog
        open={dialog === "reverse"}
        onClose={close}
        title="Reverse this award?"
        description="The gold comes off the customer's progress (never below zero) and they are told. Then confirm it's you with your authenticator app."
        footer={
          <Button
            block
            variant="destructive"
            celebrate={false}
            type="submit"
            form={reverseForm}
            loading={busy}
            disabled={reason === ""}
            data-testid="reverse-confirm"
          >
            Continue
          </Button>
        }
      >
        <form
          id={reverseForm}
          onSubmit={(e) => {
            e.preventDefault();
            void submitReverse();
          }}
        >
          <Select
            label="Reason"
            value={reason}
            placeholder="Choose a reason"
            options={REVERSAL_REASON_OPTIONS}
            onChange={(e) => {
              setReason(e.target.value as ReversalReasonValue);
              setReverseError(undefined);
            }}
            error={reverseError}
            data-testid="reverse-reason"
          />
        </form>
      </ResponsiveDialog>
      <ReasonDialog
        open={dialog === "suspend-customer"}
        title="Suspend this customer?"
        description="Their account is blocked at once: they're signed out and can't sign in until an admin unblocks it on the Customers page."
        confirm="Suspend customer"
        destructive
        testId="suspend-customer"
        onClose={close}
        submit={async (text) => {
          const sent = await send(() => suspendFraudFlagCustomerAction({ flagId, reason: text }));
          if (sent.ok) {
            done("Customer suspended.");
            return null;
          }
          return sent.problem;
        }}
      />
      <ReasonDialog
        open={dialog === "suspend-staff"}
        title="Suspend this team member?"
        description={`They lose access to ${shopName ?? "the shop"} at once, and its owners are told. Then confirm it's you with your authenticator app.`}
        confirm="Continue"
        destructive
        testId="suspend-staff"
        label="Note (optional)"
        min={0}
        max={NOTE_MAX}
        hint={NOTE_HINT}
        onClose={close}
        submit={(note) => act({ kind: "suspend-staff", note: note.trim() })}
      />
      <ReasonDialog
        open={dialog === "contact"}
        title={`Message ${shopName ?? "the shop"}?`}
        description="The shop's owners see this message in their inbox (with the receipt number when the flag is about one). Don't include customer names."
        confirm="Send message"
        testId="contact"
        label="Message to the shop"
        min={1}
        max={NOTE_MAX}
        hint="Plain text, up to 500 characters."
        onClose={close}
        submit={async (message) => {
          const sent = await send(() => contactFraudFlagShopAction({ flagId, message }));
          if (sent.ok) {
            done("Message sent to the shop.");
            return null;
          }
          return sent.problem;
        }}
      />
      <ReasonDialog
        open={dialog === "void"}
        title="Void this game?"
        description="The game comes off the leaderboard and the player's best is worked out again. A bonus already paid stays."
        confirm="Void game"
        destructive
        testId="void"
        label="Note (optional)"
        min={0}
        max={NOTE_MAX}
        hint={NOTE_HINT}
        onClose={close}
        submit={async (note) => {
          const sent = await send(() =>
            voidFraudFlagGameAction({ flagId, ...(note.trim() ? { note } : {}) }),
          );
          if (sent.ok) {
            done("Void requested. The game comes off the board in a moment.");
            return null;
          }
          return sent.problem;
        }}
      />
      <StepUpDialog
        open={dialog === "step-up"}
        description={
          stepUpPurpose === "fraud-staff-suspend"
            ? "Suspending a team member needs a fresh code. Enter the code from your authenticator app."
            : "Reversing an award needs a fresh code. Enter the code from your authenticator app."
        }
        confirm="Confirm"
        destructive
        testId="fraud-step-up"
        verify={(proof) => stepUpForFraudFlagAction({ flagId, purpose: stepUpPurpose, ...proof })}
        onClose={() => {
          setPending(null);
          setDialog(null);
        }}
        onConfirmed={async () => {
          if (!pending) return;
          const problem = await act(pending);
          if (problem) {
            setDialog(null);
            setPending(null);
            toast(problem.message, "error");
          }
        }}
      />
    </section>
  );
}
