"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cancelMyRecoveryAction } from "./actions";

/**
 * Me's notice while two admins' approved move of the login email waits out its 72-hour hold (P2-13 plan §4 [8],
 * PRODUCT §16): where it goes (masked) and when, and a Cancel the customer can press if they didn't ask for it.
 * The old address got the same choice by email.
 *
 * Me renders this whether or not a recovery is pending (`recovery` null: nothing shows), so "Change stopped"
 * stays on screen after the refresh that follows the stop: that refresh no longer has a pending recovery, and a
 * notice Me rendered only while one is pending would unmount and take the confirmation with it (KI-319).
 */
export function RecoveryNotice({
  recovery,
}: {
  recovery: {
    recoveryId: string;
    newEmailMasked: string;
    /** Already formatted (UK time). */
    changesAt: string;
  } | null;
}): React.JSX.Element | null {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!recovery && !done) return null;

  async function stop(recoveryId: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await cancelMyRecoveryAction({ recoveryId });
    setBusy(false);
    if (!res.ok) {
      setError(res.error.message);
      return false;
    }
    setDone(true);
    router.refresh();
    return true;
  }

  return (
    <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="me-recovery-notice">
      <h2 className="text-h3">Your login email is changing</h2>
      {done || !recovery ? (
        <p className="text-body" role="status" data-testid="me-recovery-stopped">
          Change stopped. Your account keeps its current email address.
        </p>
      ) : (
        <>
          <p className="text-body">
            Our team approved a request to move your Moz Rewards account to{" "}
            <span className="font-semibold [overflow-wrap:anywhere]">
              {recovery.newEmailMasked}
            </span>
            . It changes on <span className="font-semibold">{recovery.changesAt}</span>.
          </p>
          <p className="text-body text-ink-2">
            Didn&apos;t ask for this? Stop it now, and contact Moz Rewards support so we can check
            your account.
          </p>
          <div>
            <Button
              variant="orbit"
              loading={busy}
              celebrate={false}
              onClick={() => stop(recovery.recoveryId)}
              data-testid="me-recovery-cancel"
            >
              Stop the change
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-small text-danger" data-testid="me-recovery-error">
              {error}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}
