"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import type { DecisionAction, ModerationItemKind } from "@/lib/moderation/policy";
import { useHydrated } from "@/lib/use-hydrated";
import { decideModerationAction } from "./actions";
import { type DecisionButton, decisionButtons, removeReasonBounds } from "./view";
import { problemOf, ReasonDialog } from "../ReasonDialog";

const DIALOG: Readonly<
  Record<"remove" | "warn" | "suspend", { title: string; description: string; confirm: string }>
> = {
  remove: {
    title: "Remove this?",
    description:
      "It disappears from the Marketplace at once. The seller is told the reason and can appeal; an upheld removal adds a strike.",
    confirm: "Remove",
  },
  warn: {
    title: "Warn the seller?",
    description: "The seller is told the reason and can appeal. A warning adds a strike.",
    confirm: "Warn",
  },
  suspend: {
    title: "Suspend the seller?",
    description:
      "Every listing of theirs leaves the Marketplace at once and they can't sell or reveal numbers until it is lifted. They are told the reason and can appeal.",
    confirm: "Suspend",
  },
};

const DONE: Readonly<Record<DecisionAction, string>> = {
  approve: "Approved",
  remove: "Removed",
  warn: "Warning sent",
  suspend: "Seller suspended",
  dismiss: "Dismissed",
};

/**
 * The decision buttons on an open item (P4-04 plan §4.2): Approve and Dismiss at once; Remove, Warn and Suspend ask
 * for the reason the seller reads. Each names the item's version as read, so an edit since then is refused
 * ("changed"), and a second moderator gets "Already decided". The server checks everything again.
 */
export function DecisionPanel({
  itemId,
  kind,
  version,
  disabledReason,
  held = false,
}: {
  itemId: string;
  kind: ModerationItemKind;
  version: number;
  /** Why this moderator can't decide (they reported it), or null. */
  disabledReason: string | null;
  /** A listing waiting for review: no Warn or Suspend (the definer answers `held`; P4-A close C1). */
  held?: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [asking, setAsking] = useState<DecisionButton | null>(null);
  const [busy, setBusy] = useState<DecisionAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(action: DecisionAction, reason: string): Promise<string | null> {
    const res = await decideModerationAction({ itemId, action, reason, expectedVersion: version });
    if (!res.ok) return problemOf(res.error).message;
    toast(DONE[action]);
    router.refresh();
    return null;
  }

  async function now(action: DecisionAction): Promise<void> {
    setBusy(action);
    setError(null);
    try {
      const problem = await decide(action, "");
      if (problem) setError(problem);
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(null);
    }
  }

  const buttons = decisionButtons(kind, held);
  const dialog =
    asking && asking.action !== "approve" && asking.action !== "dismiss" ? asking : null;
  const bounds = dialog ? removeReasonBounds(kind, dialog.action) : { min: 3, max: 500 };

  return (
    <div className="flex flex-col gap-3" data-testid="decision-panel">
      {disabledReason ? (
        <p className="text-small text-ink-2" data-testid="decision-disabled">
          {disabledReason}
        </p>
      ) : null}
      {/* One full-width column below `sm`: in two columns the ghost buttons floated without an edge (D-LOW). */}
      <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
        {buttons.map((b) => (
          <Button
            key={b.action}
            size={46}
            variant={b.destructive ? "destructive" : b.action === "approve" ? "molten" : "ghost"}
            celebrate={false}
            disabled={!hydrated || disabledReason !== null || (busy !== null && busy !== b.action)}
            loading={busy === b.action}
            onClick={() => {
              setError(null);
              if (b.reasoned) setAsking(b);
              else void now(b.action);
            }}
            data-testid={`decide-${b.action}`}
          >
            {b.label}
          </Button>
        ))}
      </div>
      {error ? (
        <p
          role="alert"
          className="text-small text-danger font-semibold"
          data-testid="decision-error"
        >
          {error}
        </p>
      ) : null}
      <ReasonDialog
        open={dialog !== null}
        title={dialog ? DIALOG[dialog.action as keyof typeof DIALOG].title : ""}
        description={dialog ? DIALOG[dialog.action as keyof typeof DIALOG].description : ""}
        confirm={dialog ? DIALOG[dialog.action as keyof typeof DIALOG].confirm : ""}
        destructive={dialog?.destructive ?? false}
        testId="decide-reason"
        min={bounds.min}
        max={bounds.max}
        reasonHint={
          kind === "offer" || kind === "private_offer_flag"
            ? "The shop's owners read it."
            : "The seller reads it; it's kept in the audit log."
        }
        onClose={() => {
          setAsking(null);
        }}
        submit={async (reason) => {
          if (!dialog) return null;
          const problem = await decide(dialog.action, reason);
          if (problem) return { message: problem, on: "reason" };
          setAsking(null);
          return null;
        }}
      />
    </div>
  );
}
