"use client";

import { Download } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/TextField";
import { usePasskeyStepUp } from "@/features/auth/passkey-step-up";
import { proveWithPasskey } from "@/features/auth/prove-with-passkey";
import { EXPORT_LIMIT_MESSAGE, EXPORTS_PER_DAY } from "@/lib/customer-export";
import {
  customerExportStateAction,
  customerExportTokenAction,
  requestCustomerExportAction,
  stepUpForExportAction,
} from "./actions";

/** How often the dialog asks whether the file is ready, and for how long before it says "still preparing". */
export const EXPORT_POLL_MS = 2000;
export const EXPORT_POLL_LIMIT = 90;
/**
 * After a step change the footer's Close takes Confirm's place: for this long it ignores taps, so the second tap of
 * a slow double tap on Confirm doesn't close the dialog (and lose the file; P2-A close QA).
 */
export const EXPORT_FOOTER_HOLD_MS = 1000;

type Step =
  | { kind: "code" }
  | { kind: "limit" }
  | { kind: "preparing"; exportId: string; already: boolean }
  | { kind: "ready"; exportId: string; rows: number | null }
  | { kind: "failed" }
  | { kind: "slow" };

/**
 * The owner's customer export (P2-03, COMPLIANCE §2, SECURITY §2 re-auth, §4 CSV). The owner confirms with a code
 * from their authenticator app (a 5-minute single-use grant), the file is prepared by a job, and the download is a
 * form POST with a one-time token (never in a URL), so the browser saves the attachment and a refusal comes back
 * to the Customers page as `?export=<reason>`. The CSV holds only the COMPLIANCE §2 columns the job writes.
 */
export function CustomerExport({
  shopId,
  members,
  allowance,
}: {
  shopId: string;
  members: number;
  /**
   * Today's allowance (the page's `readExportAllowance`): with none left and nothing being prepared, the dialog says
   * so before asking for the code (P4-10, FOLLOWUPS L129). One still being prepared is picked up again, limit or not.
   */
  allowance: { left: number; preparing: boolean };
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "code" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const form = useRef<HTMLFormElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const stepAt = useRef(0);

  const close = (): void => {
    setOpen(false);
  };
  const start = (): void => {
    setStep({ kind: allowance.left > 0 || allowance.preparing ? "code" : "limit" });
    setCode("");
    setError(undefined);
    setOpen(true);
  };

  /** `withPasskey`: confirmed with a passkey instead of the code (C-118, P5-07). */
  const confirm = async (withPasskey = false): Promise<void> => {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const checked = withPasskey
        ? await proveWithPasskey((proof) => stepUpForExportAction({ shopId, ...proof }))
        : await stepUpForExportAction({ shopId, code });
      if (!checked.ok && checked.error.code === "RATE_LIMITED") {
        // A stale page: the limit was reached elsewhere since it loaded (the code was not checked).
        stepAt.current = Date.now();
        setStep({ kind: "limit" });
        return;
      }
      if (!checked.ok) {
        setError(checked.error.fieldErrors?.["code"]?.[0] ?? checked.error.message);
        setTries((n) => n + 1);
        return;
      }
      const queued = await requestCustomerExportAction({ shopId });
      if (!queued.ok) {
        setError(queued.error.message);
        setTries((n) => n + 1);
        return;
      }
      setError(undefined);
      stepAt.current = Date.now();
      setStep({
        kind: "preparing",
        exportId: queued.data.exportId,
        already: queued.data.status === "already-preparing",
      });
      // Today's count on the page (the next export's dialog) follows the one just queued.
      if (queued.data.status === "queued") router.refresh();
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  };

  // Poll while the job prepares the file (stops on close, on ready or failed, and after the limit).
  const preparing = step.kind === "preparing" ? step.exportId : null;
  useEffect(() => {
    if (!open || !preparing) return;
    let polls = 0;
    let stopped = false;
    const timer = window.setInterval(() => {
      polls += 1;
      void customerExportStateAction({ shopId, exportId: preparing }).then((res) => {
        if (stopped) return;
        if (!res.ok) {
          stopped = true;
          setStep({ kind: "failed" });
          return;
        }
        if (res.data.status === "ready" && res.data.downloadable) {
          stopped = true;
          setStep({ kind: "ready", exportId: preparing, rows: res.data.rowCount });
        } else if (res.data.status === "failed" || res.data.status === "ready") {
          stopped = true;
          setStep({ kind: "failed" });
        } else if (polls >= EXPORT_POLL_LIMIT) {
          stopped = true;
          setStep({ kind: "slow" });
        }
      });
    }, EXPORT_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, preparing, shopId]);

  const download = async (exportId: string): Promise<void> => {
    setBusy(true);
    try {
      const res = await customerExportTokenAction({ shopId, exportId });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      if (!form.current || !tokenField.current) return;
      tokenField.current.value = res.data.token;
      form.current.submit();
      tokenField.current.value = "";
      close();
    } finally {
      setBusy(false);
    }
  };

  const footer =
    step.kind === "code" ? (
      <Button
        block
        loading={busy}
        disabled={code.trim().length !== 6 || passkeyBusy}
        onClick={() => void confirm()}
        data-testid="export-confirm"
      >
        Confirm and prepare
      </Button>
    ) : step.kind === "ready" ? (
      <Button
        block
        loading={busy}
        icon={<Icon icon={Download} size={18} />}
        onClick={() => void download(step.exportId)}
        data-testid="export-download"
      >
        Download CSV
      </Button>
    ) : step.kind === "failed" ? (
      // fix-qa-1212 Owner 1 (M5): a new export, so the code is asked for again (step-up) and the limit applies.
      <Button block onClick={start} data-testid="export-retry">
        Try again
      </Button>
    ) : (
      <Button
        block
        variant="ghost"
        onClick={() => {
          if (Date.now() - stepAt.current >= EXPORT_FOOTER_HOLD_MS) close();
        }}
        data-testid="export-close"
      >
        Close
      </Button>
    );

  return (
    <>
      <Button
        variant="ghost"
        size={46}
        // A ghost button's label sits 20 px in (`.m-btn.m-sm`); stepping back by it lines the label up with the
        // text above.
        className="-ml-5"
        icon={<Icon icon={Download} size={18} />}
        onClick={start}
        disabled={members === 0}
        data-testid="customers-export"
      >
        Export CSV
      </Button>
      <Modal
        open={open}
        onClose={close}
        title="Export customers"
        description="A CSV of your active members: name, joined, visits, last visit, total spend and birthday (day and month)."
        initialFocus={codeField}
        footer={footer}
      >
        <div data-testid="export-dialog" data-step={step.kind}>
          {step.kind === "code" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim().length === 6 && !busy && !passkeyBusy) void confirm();
              }}
              className="flex flex-col gap-3"
            >
              {allowance.preparing ? null : (
                <p className="text-small text-ink-2" data-testid="export-left">
                  {String(allowance.left)} of {String(EXPORTS_PER_DAY)} exports left today.
                </p>
              )}
              <TextField
                ref={codeField}
                label="Authenticator code"
                hint="To keep your customers' details safe, confirm it's you first."
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                  setError(undefined);
                }}
                error={error}
                errorKey={tries}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                data-testid="export-code"
              />
              {passkey ? (
                <Button
                  type="button"
                  variant="ghost"
                  size={46}
                  loading={passkeyBusy}
                  disabled={busy}
                  onClick={() => {
                    if (!passkeyBusy) void confirm(true);
                  }}
                  data-testid="export-passkey"
                >
                  Use a passkey
                </Button>
              ) : null}
            </form>
          ) : step.kind === "limit" ? (
            <p className="text-body" role="status" data-testid="export-status">
              {EXPORT_LIMIT_MESSAGE}
            </p>
          ) : step.kind === "preparing" ? (
            <p className="text-body" role="status" data-testid="export-status">
              {step.already
                ? "Your file is already being prepared. It will be ready here shortly."
                : "Preparing your file. This takes a few seconds."}
            </p>
          ) : step.kind === "ready" ? (
            <div className="flex flex-col gap-2" role="status" data-testid="export-status">
              <p className="text-body">
                Your file is ready
                {step.rows !== null
                  ? ` (${step.rows.toLocaleString("en-GB")} ${step.rows === 1 ? "member" : "members"})`
                  : ""}
                . The download link works once and is kept for 24 hours.
              </p>
              {error ? <p className="text-small text-danger">{error}</p> : null}
            </div>
          ) : step.kind === "slow" ? (
            <p className="text-body" role="status" data-testid="export-status">
              Still preparing. Close this and export again in a minute: we&apos;ll pick up the same
              file.
            </p>
          ) : (
            <p className="text-body text-danger" role="alert" data-testid="export-status">
              Couldn’t prepare the file. Try again for a new export: it asks for your code again,
              and this one still counts towards today’s {EXPORTS_PER_DAY} exports.
            </p>
          )}
        </div>
      </Modal>
      {/* The download: a plain form POST so the browser saves the attachment; the token is never in a URL. */}
      <form ref={form} method="post" action="/api/customers/export" hidden aria-hidden="true">
        <input type="hidden" name="shopId" value={shopId} readOnly />
        <input ref={tokenField} type="hidden" name="token" defaultValue="" />
      </form>
    </>
  );
}
