"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { resendOwnerInviteAction } from "./actions";

/**
 * M5 (P2-09): the admin owner/support re-send an activated shop's owner invite while nobody has joined as its owner.
 * The activation mail goes again with a fresh link (the old one stops working) and 7 more days.
 */
export function ResendOwnerInvite({ applicationId }: { applicationId: string }): React.JSX.Element {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const resend = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await resendOwnerInviteAction({ applicationId });
      if (!res.ok) {
        toast(res.error.message, "error");
        router.refresh();
        return;
      }
      toast("A new owner invite is on its way.", "success");
      router.refresh();
    } catch {
      // Offline or a server error (CR-M1): say so instead of an unhandled rejection.
      toast(networkErrorMessage(), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size={46}
      loading={busy}
      onClick={() => void resend()}
      data-testid="owner-invite-resend"
    >
      Re-send owner invite
    </Button>
  );
}
