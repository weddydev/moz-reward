"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { StepUpDialog } from "../StepUpDialog";
import { resendOwnerInviteAction, stepUpForOwnerInviteAction } from "./actions";

/**
 * M5 (P2-09): the admin owner/support re-send an activated shop's owner invite while nobody has joined as its owner.
 * The activation mail goes again with a fresh link (the old one stops working) and 7 more days. The link grants the
 * owner role, so the admin confirms it's them first (P5-14).
 */
export function ResendOwnerInvite({ applicationId }: { applicationId: string }): React.JSX.Element {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);

  const resend = async (): Promise<void> => {
    try {
      const res = await resendOwnerInviteAction({ applicationId });
      toast(
        res.ok ? "A new owner invite is on its way." : res.error.message,
        res.ok ? "success" : "error",
      );
      router.refresh();
    } catch {
      // Offline or a server error (CR-M1): say so instead of an unhandled rejection.
      toast(networkErrorMessage(), "error");
    } finally {
      // A retry always asks for a code again, though after a refusal the last one may still count for this shop (5 min).
      setConfirming(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size={46}
        onClick={() => {
          setConfirming(true);
        }}
        data-testid="owner-invite-resend"
      >
        Re-send owner invite
      </Button>
      <StepUpDialog
        open={confirming}
        description="The new link gives the owner role for this shop. Enter the code from your own authenticator app."
        confirm="Confirm and re-send"
        testId="owner-invite-step-up"
        verify={(proof) => stepUpForOwnerInviteAction({ applicationId, ...proof })}
        onClose={() => {
          setConfirming(false);
        }}
        onConfirmed={resend}
      />
    </>
  );
}
