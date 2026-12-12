"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { cancelBroadcastAction } from "./actions";

/**
 * Cancel one scheduled broadcast (P4-09; plan §2 decision 7, SHOULD 9): any admin owner, until its send time (the
 * server decides by the database clock, under the row lock). A refusal means the row changed elsewhere (sending
 * started, another owner cancelled it), so the page reloads to show its real state; a network error changed nothing.
 */
export function CancelBroadcast({
  broadcastId,
  title,
}: {
  broadcastId: string;
  title: string;
}): React.JSX.Element {
  const router = useRouter();
  const [, start] = useTransition();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      size={46}
      loading={busy}
      aria-label={`Cancel "${title}"`}
      data-testid="broadcast-cancel"
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void callAction(() => cancelBroadcastAction({ broadcastId })).then((res) => {
          setBusy(false);
          toast(
            res.ok ? "Cancelled. It won't be sent." : res.error.message,
            res.ok ? "success" : "error",
          );
          if (res.ok || res.error.code === "CONFLICT" || res.error.code === "NOT_FOUND")
            start(() => {
              router.refresh();
            });
        });
      }}
    >
      Cancel
    </Button>
  );
}
