"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { ACTION_REASON_MAX, ACTION_REASON_MIN } from "@/lib/moderation/policy";
import { useHydrated } from "@/lib/use-hydrated";
import { decideAppealAction } from "./actions";
import { problemOf, ReasonDialog } from "../ReasonDialog";

/**
 * Grant or refuse one appeal (P4-04 plan §4.2, D4, D5): granting revokes the strike (and restores a removed listing
 * that hasn't expired, or lifts the suspension it caused); refusing gives the reason the seller reads. A different
 * moderator decides; the one who made the decision may only when no other active moderator exists (the server
 * decides that and records it).
 */
export function AppealDecision({
  appealId,
  title,
  mine,
}: {
  appealId: string;
  title: string;
  /** The appealed decision is the viewer's own. */
  mine: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [refusing, setRefusing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function grant(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await decideAppealAction({ appealId, grant: true, reason: "" });
      if (!res.ok) {
        setError(problemOf(res.error).message);
        return;
      }
      toast("Appeal granted");
      router.refresh();
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="appeal-decision">
      {mine ? (
        <p className="text-small text-ink-2" data-testid="appeal-mine">
          You made this decision, so another moderator should decide the appeal.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size={46}
          variant="molten"
          celebrate={false}
          disabled={!hydrated}
          loading={busy}
          aria-label={`Grant the appeal on ${title}`}
          onClick={() => void grant()}
          data-testid="appeal-grant"
        >
          Grant
        </Button>
        <Button
          size={46}
          variant="ghost"
          celebrate={false}
          disabled={!hydrated || busy}
          aria-label={`Refuse the appeal on ${title}`}
          onClick={() => {
            setError(null);
            setRefusing(true);
          }}
          data-testid="appeal-refuse"
        >
          Refuse
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-small text-danger font-semibold" data-testid="appeal-error">
          {error}
        </p>
      ) : null}
      <ReasonDialog
        open={refusing}
        title="Refuse this appeal?"
        description="The decision stands and its strike stays. The seller is told the reason."
        confirm="Refuse appeal"
        testId="appeal-refuse"
        min={ACTION_REASON_MIN}
        max={ACTION_REASON_MAX}
        reasonHint="The seller reads it; it's kept in the audit log."
        onClose={() => {
          setRefusing(false);
        }}
        submit={async (reason) => {
          const res = await decideAppealAction({ appealId, grant: false, reason });
          if (!res.ok) return problemOf(res.error);
          setRefusing(false);
          toast("Appeal refused");
          router.refresh();
          return null;
        }}
      />
    </div>
  );
}
