"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { runIntegrityCheckAction } from "@/features/admin/integrity/actions";
import { networkErrorMessage } from "@/features/auth/network";

/**
 * "Run reconciliation now" (P1-17 action, P2-15 step D button): queues the nightly integrity run at once (3 a minute
 * per owner; a run already in progress makes it skip). Its results show on this page after the run.
 */
export function RunReconciliation(): React.JSX.Element {
  const [busy, setBusy] = useState(false);

  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await runIntegrityCheckAction({});
      toast(
        res.ok
          ? "Reconciliation queued. Reload in a few minutes to see its results."
          : res.error.message,
        res.ok ? "success" : "error",
      );
    } catch {
      toast(networkErrorMessage(), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="orbit"
      size={46}
      loading={busy}
      onClick={() => void run()}
      data-testid="integrity-run"
    >
      Run reconciliation now
    </Button>
  );
}
