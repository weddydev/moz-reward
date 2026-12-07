"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { cancelAnnouncementAction } from "./actions";

/**
 * Cancel one scheduled announcement (P3-08): its slot of the week's cap frees at once. Owner only (the action checks
 * again); refused once sending has started.
 */
export function CancelAnnouncement({
  shopId,
  announcementId,
  title,
}: {
  shopId: string;
  announcementId: string;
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
      data-testid="announcement-cancel"
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void callAction(() => cancelAnnouncementAction({ shopId, announcementId })).then((res) => {
          setBusy(false);
          toast(
            res.ok ? "Cancelled. Its slot is free again." : res.error.message,
            res.ok ? "success" : "error",
          );
          // A refusal means the row changed elsewhere (a second tab, the send starting): show its real state and
          // the real quota (P3-C close QA Q5). A network error changed nothing.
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
