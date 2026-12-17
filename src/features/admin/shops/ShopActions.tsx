"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import {
  closeShopAction,
  restoreShopAction,
  stepUpForShopCloseAction,
  suspendShopAction,
} from "./actions";
import { startViewAsAction } from "./view-as-actions";
import { type Problem, problemOf, ReasonDialog } from "../ReasonDialog";
import { StepUpDialog } from "../StepUpDialog";

type Dialog = "suspend" | "restore" | "close" | "step-up" | null;

/**
 * The admin shop page's actions (P2-12, plan §1–4): View as shop (owner, support), Suspend / Restore (owner,
 * support; a reason the owners' email quotes) and Close (admin owner: reason, the shop code typed, then a fresh
 * authenticator code). The page passes only what the status and the role allow; the server checks it all again.
 */
export function ShopActions({
  shopId,
  shopName,
  shopCode,
  canViewAs,
  canSuspend,
  canRestore,
  canClose,
}: {
  shopId: string;
  shopName: string;
  shopCode: string;
  canViewAs: boolean;
  canSuspend: boolean;
  canRestore: boolean;
  canClose: boolean;
}): React.JSX.Element | null {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [closeInput, setCloseInput] = useState<{ reason: string; confirmCode: string } | null>(
    null,
  );
  const [viewing, setViewing] = useState(false);

  if (!canViewAs && !canSuspend && !canRestore && !canClose) return null;

  const done = (message: string): void => {
    setDialog(null);
    toast(message, "success");
    router.refresh();
  };

  const viewAs = async (): Promise<void> => {
    setViewing(true);
    const sent = await withNetworkGuard(() => startViewAsAction({ shopId }));
    const problem = !sent.ok ? sent.message : !sent.value.ok ? sent.value.error.message : null;
    if (problem !== null) {
      setViewing(false);
      toast(problem, "error");
      return;
    }
    // A full load, as the banner's Exit: the shop shell and its gate start fresh in the view.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/dashboard");
  };

  const close = async (input: { reason: string; confirmCode: string }): Promise<Problem> => {
    const res = await closeShopAction({ shopId, ...input });
    if (res.ok) {
      setCloseInput(null);
      done(`${shopName} is closed. Its members can redeem rewards for 30 days.`);
      return null;
    }
    if (res.error.code === "MFA_REQUIRED") {
      setCloseInput(input);
      setDialog("step-up");
      return null;
    }
    return problemOf(res.error);
  };

  return (
    <section aria-labelledby="shop-actions" data-testid="shop-actions">
      <Card className="flex flex-col gap-3 p-5">
        <h2 id="shop-actions" className="text-h3">
          Actions
        </h2>
        {canViewAs ? (
          <>
            <Button
              block
              variant="orbit"
              size={46}
              celebrate={false}
              loading={viewing}
              onClick={() => void viewAs()}
              data-testid="view-as-start"
            >
              View as shop
            </Button>
            <p className="text-small text-ink-2">
              Opens the shop&apos;s dashboard read-only for 30 minutes. Every page you open is
              logged.
            </p>
          </>
        ) : null}
        {canSuspend ? (
          <Button
            block
            variant="ghost"
            size={46}
            onClick={() => {
              setDialog("suspend");
            }}
            data-testid="shop-suspend"
          >
            Suspend shop
          </Button>
        ) : null}
        {canRestore ? (
          <Button
            block
            size={46}
            celebrate={false}
            onClick={() => {
              setDialog("restore");
            }}
            data-testid="shop-restore"
          >
            Restore shop
          </Button>
        ) : null}
        {canClose ? (
          <Button
            block
            variant="destructive"
            size={46}
            onClick={() => {
              setDialog("close");
            }}
            // White on the shared flow's lightest band is 3:1 (C-319): this button's flow is the deeper one.
            className="[--molten-danger-flow:var(--molten-danger-flow-deep)]"
            data-testid="shop-close"
          >
            Close shop
          </Button>
        ) : null}
      </Card>

      <ReasonDialog
        open={dialog === "suspend"}
        title={`Suspend ${shopName}?`}
        description="Its team can't award or redeem until you restore it, and its members' rewards stop counting down. The owners get an email with your reason."
        confirm="Suspend shop"
        destructive
        testId="suspend"
        onClose={() => {
          setDialog(null);
        }}
        submit={async (reason) => {
          const res = await suspendShopAction({ shopId, reason });
          if (res.ok) {
            done(`${shopName} is suspended.`);
            return null;
          }
          return problemOf(res.error);
        }}
      />
      <ReasonDialog
        open={dialog === "restore"}
        title={`Restore ${shopName}?`}
        description="The shop works again, and its members' rewards get back the days it was suspended. The owners get an email."
        confirm="Restore shop"
        testId="restore"
        onClose={() => {
          setDialog(null);
        }}
        submit={async (reason) => {
          const res = await restoreShopAction({ shopId, reason });
          if (res.ok) {
            done(`${shopName} is restored.`);
            return null;
          }
          return problemOf(res.error);
        }}
      />
      <ReasonDialog
        open={dialog === "close"}
        title={`Close ${shopName}?`}
        description="Closing can't be undone. Members are told and can redeem their rewards for 30 days, then the shop is archived."
        confirm="Continue"
        destructive
        testId="close"
        confirmCode={shopCode}
        confirmLabel={`Type the shop code ${shopCode} to confirm`}
        onClose={() => {
          setDialog(null);
        }}
        // The reason and the code are checked first; the authenticator step follows (MFA_REQUIRED).
        submit={(reason, confirmCode) => close({ reason, confirmCode: confirmCode ?? "" })}
      />
      <StepUpDialog
        open={dialog === "step-up"}
        description="Closing a shop can't be undone. Enter the code from your authenticator app."
        confirm="Confirm and close"
        destructive
        testId="close-step-up"
        verify={(proof) => stepUpForShopCloseAction({ shopId, ...proof })}
        onClose={() => {
          setCloseInput(null);
          setDialog(null);
        }}
        onConfirmed={async () => {
          if (!closeInput) return;
          const problem = await close(closeInput);
          if (problem) {
            setDialog(null);
            toast(problem.message, "error");
          }
        }}
      />
    </section>
  );
}
