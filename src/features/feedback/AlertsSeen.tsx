"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { markFeedbackAlertsReadAction } from "./actions";

/** Opening the Feedback page reads its alerts. In the browser, because a prefetched page hasn't been opened. */
export function AlertsSeen({ shopId, unread }: { shopId: string; unread: number }): null {
  const router = useRouter();
  useEffect(() => {
    if (unread === 0) return;
    markFeedbackAlertsReadAction({ shopId }).then(
      (res) => {
        if (res.ok) router.refresh();
      },
      () => undefined, // The badge stays until the next visit.
    );
  }, [shopId, unread, router]);
  return null;
}
