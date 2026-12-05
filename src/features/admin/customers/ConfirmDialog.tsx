"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { networkErrorMessage } from "@/features/auth/network";

/**
 * A yes/no step on the admin customer page (P2-13): what will happen, one button to go ahead. A refusal from the
 * server is shown in the dialog, which stays open; so is the network message when the call never reaches it.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirm,
  destructive = false,
  testId,
  onClose,
  run,
}: {
  open: boolean;
  title: string;
  description: string;
  confirm: string;
  destructive?: boolean;
  testId: string;
  onClose: () => void;
  /** The problem to show, or null when it worked (the caller closes the dialog). */
  run: () => Promise<string | null>;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setProblem(null);
        onClose();
      }}
      title={title}
      description={description}
      footer={
        <Button
          block
          variant={destructive ? "destructive" : "molten"}
          celebrate={false}
          loading={busy}
          onClick={() => {
            setBusy(true);
            void run()
              .then(setProblem, () => {
                setProblem(networkErrorMessage());
              })
              .finally(() => {
                setBusy(false);
              });
          }}
          data-testid={`${testId}-confirm`}
        >
          {confirm}
        </Button>
      }
    >
      {problem ? (
        <p role="alert" className="text-body text-danger" data-testid={`${testId}-error`}>
          {problem}
        </p>
      ) : null}
    </ResponsiveDialog>
  );
}
