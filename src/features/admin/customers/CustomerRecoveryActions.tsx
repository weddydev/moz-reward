"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { formatDateTime } from "@/lib/format-date";
import { approveRecoveryAction, cancelRecoveryAction, stepUpForRecoveryAction } from "./actions";
import { ConfirmDialog } from "./ConfirmDialog";
import { StepUpDialog } from "../StepUpDialog";

/**
 * One recovery's actions on the admin customer page (P2-13, plan §4): Approve (a different admin, once the new
 * address is confirmed; the server checks the rest and the TOTP step-up for this request comes last) and Cancel
 * (any admin owner/support while it is open or on hold). The page says why Approve isn't offered.
 */
export function CustomerRecoveryActions({
  recoveryId,
  status,
  approvable,
  approveNote,
}: {
  recoveryId: string;
  status: "open" | "approved";
  /** This admin may try to approve (open, new address confirmed, opened by someone else). */
  approvable: boolean;
  /** Why it can't be approved yet, shown instead of the button. */
  approveNote: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<"approve" | "step-up" | "cancel" | null>(null);

  /** The problem to show, or null; MFA_REQUIRED opens the step-up and comes back here after it. */
  async function approve(): Promise<string | null> {
    const res = await approveRecoveryAction({ recoveryId });
    if (!res.ok) {
      if (res.error.code === "MFA_REQUIRED") {
        setDialog("step-up");
        return null;
      }
      return res.error.message;
    }
    setDialog(null);
    toast(
      `Approved. The email address changes after ${formatDateTime(new Date(res.data.holdUntil))} unless it's cancelled.`,
      "success",
    );
    router.refresh();
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {status === "open" && approvable ? (
        <Button
          size={46}
          celebrate={false}
          onClick={() => {
            setDialog("approve");
          }}
          data-testid="recovery-approve"
        >
          Approve
        </Button>
      ) : null}
      <Button
        size={46}
        variant="ghost"
        celebrate={false}
        onClick={() => {
          setDialog("cancel");
        }}
        data-testid="recovery-cancel"
      >
        Cancel request
      </Button>
      {status === "open" && approveNote ? (
        <span className="text-small text-ink-2" data-testid="recovery-approve-note">
          {approveNote}
        </span>
      ) : null}
      <ConfirmDialog
        open={dialog === "approve"}
        title="Approve this recovery?"
        description="The old address is told straight away and can stop it. After 72 hours the account's email address changes, the customer is signed out everywhere and signs in again with the new address."
        confirm="Continue"
        testId="recovery-approve"
        onClose={() => {
          setDialog(null);
        }}
        run={approve}
      />
      <StepUpDialog
        open={dialog === "step-up"}
        description="Approving moves the account to a new email address. Enter the code from your authenticator app."
        confirm="Confirm and approve"
        testId="recovery-step-up"
        verify={(proof) => stepUpForRecoveryAction({ recoveryId, ...proof })}
        onClose={() => {
          setDialog(null);
        }}
        onConfirmed={async () => {
          const problem = await approve();
          if (problem) {
            setDialog(null);
            toast(problem, "error");
          }
        }}
      />
      <ConfirmDialog
        open={dialog === "cancel"}
        title="Cancel this recovery?"
        description="The account keeps its current email address. To move it later, open a new request."
        confirm="Cancel request"
        destructive
        testId="recovery-cancel"
        onClose={() => {
          setDialog(null);
        }}
        run={async () => {
          const res = await cancelRecoveryAction({ recoveryId });
          if (!res.ok) return res.error.message;
          setDialog(null);
          toast("Recovery cancelled.", "success");
          router.refresh();
          return null;
        }}
      />
    </div>
  );
}
