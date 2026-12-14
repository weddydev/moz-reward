"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { progressComplaintAction } from "./actions";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * A data protection complaint's next step on its admin page (P5-01 step E, C-314; COMPLAINTS_PROCESS §2): "Mark
 * acknowledged" once the written acknowledgement is sent (outside the app), and "Close" once the outcome is sent.
 * Closing an open one acknowledges it too. Forward only; the server refuses the admin's own complaint.
 */
export function ComplaintActions({
  id,
  status,
}: {
  id: string;
  status: "open" | "acknowledged";
}): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<"acknowledged" | "closed" | null>(null);

  async function move(to: "acknowledged" | "closed"): Promise<string | null> {
    const res = await progressComplaintAction({ id, to });
    if (!res.ok) return res.error.message;
    setDialog(null);
    toast(to === "acknowledged" ? "Marked acknowledged." : "Complaint closed.", "success");
    router.refresh();
    return null;
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {status === "open" ? (
        <Button
          variant="molten"
          size={46}
          celebrate={false}
          onClick={() => {
            setDialog("acknowledged");
          }}
          data-testid="complaint-acknowledge"
        >
          Mark acknowledged
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size={46}
        celebrate={false}
        onClick={() => {
          setDialog("closed");
        }}
        data-testid="complaint-close"
      >
        Close complaint
      </Button>
      <ConfirmDialog
        open={dialog === "acknowledged"}
        title="Mark this complaint acknowledged?"
        description="Do this once you've sent the customer a written acknowledgement. It can't be undone."
        confirm="Mark acknowledged"
        testId="complaint-ack"
        onClose={() => {
          setDialog(null);
        }}
        run={() => move("acknowledged")}
      />
      <ConfirmDialog
        open={dialog === "closed"}
        title="Close this complaint?"
        description="Do this once you've told the customer the outcome and what was done. It can't be reopened; the record is kept 3 years."
        confirm="Close complaint"
        testId="complaint-closing"
        onClose={() => {
          setDialog(null);
        }}
        run={() => move("closed")}
      />
    </div>
  );
}
