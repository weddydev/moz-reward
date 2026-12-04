"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { ADMIN_REASON } from "@/lib/shop-admin";
import {
  closeShopAction,
  restoreShopAction,
  stepUpForShopCloseAction,
  suspendShopAction,
} from "./actions";
import { startViewAsAction } from "./view-as-actions";

type Dialog = "suspend" | "restore" | "close" | "step-up" | null;
/** A refused submit: the message and the field it belongs to (the code field, else the reason). */
type Problem = { message: string; on: "reason" | "code" } | null;

export const problemOf = (error: {
  message: string;
  fieldErrors?: Record<string, string[] | undefined>;
}): NonNullable<Problem> => {
  const code = error.fieldErrors?.["confirmCode"]?.[0];
  if (code) return { message: code, on: "code" };
  return { message: error.fieldErrors?.["reason"]?.[0] ?? error.message, on: "reason" };
};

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
    const res = await startViewAsAction({ shopId });
    if (!res.ok) {
      setViewing(false);
      toast(res.error.message, "error");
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
        onClose={() => {
          setDialog(null);
        }}
        // The reason and the code are checked first; the authenticator step follows (MFA_REQUIRED).
        submit={(reason, confirmCode) => close({ reason, confirmCode: confirmCode ?? "" })}
      />
      <StepUpDialog
        open={dialog === "step-up"}
        shopId={shopId}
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

export function ReasonDialog({
  open,
  title,
  description,
  confirm,
  destructive = false,
  testId,
  confirmCode,
  onClose,
  submit,
}: {
  open: boolean;
  title: string;
  description: string;
  confirm: string;
  destructive?: boolean;
  testId: string;
  /** When set, the admin types this shop code to confirm. */
  confirmCode?: string;
  onClose: () => void;
  /** The problem to show, or null when it worked. */
  submit: (reason: string, confirmCode?: string) => Promise<Problem>;
}): React.JSX.Element {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<NonNullable<Problem> | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const length = reason.trim().length;
  const fits = length >= ADMIN_REASON.min && length <= ADMIN_REASON.max;
  const codeTyped = confirmCode === undefined || typed.trim().length > 0;

  async function send(): Promise<void> {
    setBusy(true);
    try {
      const problem = await submit(reason, confirmCode === undefined ? undefined : typed);
      if (problem) {
        setError(problem);
        setTries((n) => n + 1);
        return;
      }
      setReason("");
      setTyped("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={title}
      description={description}
      footer={
        <Button
          block
          variant={destructive ? "destructive" : "molten"}
          celebrate={false}
          type="submit"
          form={formId}
          loading={busy}
          disabled={!fits || !codeTyped}
          data-testid={`${testId}-confirm`}
        >
          {confirm}
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (fits && codeTyped && !busy) void send();
        }}
      >
        <div className="flex flex-col gap-2">
          <TextArea
            label="Reason"
            hint={`${String(ADMIN_REASON.min)} to ${String(ADMIN_REASON.max)} characters. It is kept in the audit log.`}
            rows={4}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
            }}
            error={error?.on === "reason" ? error.message : undefined}
            errorKey={tries}
            data-testid={`${testId}-reason`}
          />
          <span
            className={
              length > ADMIN_REASON.max
                ? "text-small text-danger tabular-nums"
                : "text-small text-ink-2 tabular-nums"
            }
          >
            {length} / {ADMIN_REASON.max}
          </span>
        </div>
        {confirmCode !== undefined ? (
          <TextField
            label={`Type the shop code ${confirmCode} to confirm`}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setError(null);
            }}
            error={error?.on === "code" ? error.message : undefined}
            errorKey={tries}
            data-testid={`${testId}-code`}
          />
        ) : null}
      </form>
    </Modal>
  );
}

const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

function StepUpDialog({
  open,
  shopId,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  shopId: string;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [blocked, setBlocked] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();

  async function confirm(): Promise<void> {
    setBusy(true);
    try {
      const res = await stepUpForShopCloseAction({ shopId, code });
      if (!res.ok) {
        if (res.error.code === "FORBIDDEN") setBlocked(res.error.message);
        else setError(res.error.fieldErrors?.["code"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setCode("");
      setError(undefined);
      await onConfirmed();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        setCode("");
        setError(undefined);
        onClose();
      }}
      title="Confirm it's you"
      description="Closing a shop can't be undone. Enter the code from your authenticator app."
      initialFocus={field}
      footer={
        blocked ? (
          <Link href="/staff/security" className={buttonClasses({ block: true })}>
            Open Security settings
          </Link>
        ) : (
          <Button
            block
            variant="destructive"
            type="submit"
            form={formId}
            loading={busy}
            disabled={code.length !== 6}
            data-testid="close-step-up-confirm"
          >
            Confirm and close
          </Button>
        )
      }
    >
      {blocked ? (
        <p role="alert" className="text-body" data-testid="close-step-up-blocked">
          {blocked}
        </p>
      ) : (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 6 && !busy) void confirm();
          }}
        >
          <TextField
            ref={field}
            label="Code from your authenticator app"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              setCode(digits(e.target.value));
              setError(undefined);
            }}
            error={error}
            errorKey={tries}
            data-testid="close-step-up-code"
          />
        </form>
      )}
    </Modal>
  );
}
