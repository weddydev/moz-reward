"use client";

import { Download, FileMinus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { type Column, Table } from "@/components/ui/Table";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { isNetworkError, networkErrorMessage, thrownErrorMessage } from "@/features/auth/network";
import { usePasskeyStepUp } from "@/features/auth/passkey-step-up";
import { proveWithPasskey } from "@/features/auth/prove-with-passkey";
import { FileDownloadButton } from "@/features/files/FileDownloadButton";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { codePoints, CREDIT_NOTE_REASON, creditReasonProblem } from "@/lib/credit-notes";
import type { Currency } from "@/lib/money";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { amountLabel, amountUnit, parseAmount } from "../billing-view";
import { STEP_UP_CODE_HINT } from "../StepUpDialog";
import { issueCreditNoteAction, stepUpForCreditNoteAction } from "./credit-note-actions";

/**
 * Credit notes on Plans & payments (P2-12 step E, C-133; admin owner/finance). An issued invoice never changes: a
 * credit note against it corrects a wrong amount or customer. The dialog takes the amount and the reason, then a
 * fresh authenticator code for that invoice (the server answers MFA_REQUIRED until one is given); the server checks
 * the role, the cap and every legal field again.
 */

export type CreditableInvoice = {
  id: string;
  number: string;
  shop: string;
  amount: string;
  /** The invoice's own currency: an old one in pounds is credited in pounds, wherever its shop is. */
  currency: Currency;
};

export type CreditNoteRowView = {
  id: string;
  number: string;
  invoiceNumber: string;
  shop: string;
  issued: string;
  amount: string;
  pdfReady: boolean;
};

type Problem = { message: string; on: "amount" | "reason" } | null;

/** The "Credit note" button on an invoice row; opens the issue dialog. */
/**
 * A credit note request that got no answer (P2-C close security review S2): offline, it never left, so "try again"
 * is right; otherwise the server may have issued it, so the admin checks the list before a second one.
 */
export const CREDIT_NOTE_UNCONFIRMED =
  "We couldn't confirm whether the credit note was issued. Check Credit notes on this page before you try again.";

function issueLostMessage(err: unknown): string {
  if (typeof navigator !== "undefined" && !navigator.onLine) return networkErrorMessage();
  return isNetworkError(err) ? CREDIT_NOTE_UNCONFIRMED : thrownErrorMessage(err);
}

export function CreditNoteButton({ invoice }: { invoice: CreditableInvoice }): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<"form" | "step-up" | null>(null);
  const [pending, setPending] = useState<{ amountPence: number; reason: string } | null>(null);

  const issue = async (input: { amountPence: number; reason: string }): Promise<Problem> => {
    const res = await issueCreditNoteAction({
      invoiceId: invoice.id,
      ...input,
      shownCurrency: invoice.currency,
    });
    if (res.ok) {
      setPending(null);
      setDialog(null);
      toast(`Credit note ${res.data.number} issued against ${invoice.number}.`, "success");
      router.refresh();
      return null;
    }
    if (res.error.code === "MFA_REQUIRED") {
      setPending(input);
      setDialog("step-up");
      return null;
    }
    const amount = res.error.fieldErrors?.["amountPence"]?.[0];
    if (amount) return { message: amount, on: "amount" };
    const reason = res.error.fieldErrors?.["reason"]?.[0];
    return { message: reason ?? res.error.message, on: reason ? "reason" : "amount" };
  };

  return (
    <>
      <button
        type="button"
        className="hit-44 text-small inline-flex items-center gap-1 font-semibold underline underline-offset-2"
        aria-label={`Issue a credit note against invoice ${invoice.number}`}
        onClick={() => {
          setDialog("form");
        }}
        data-testid="credit-note-open"
      >
        <Icon icon={FileMinus} size={16} />
        Credit note
      </button>
      <CreditNoteDialog
        open={dialog === "form"}
        invoice={invoice}
        onClose={() => {
          setDialog(null);
        }}
        submit={issue}
      />
      <CreditStepUpDialog
        open={dialog === "step-up"}
        invoiceId={invoice.id}
        onClose={() => {
          setPending(null);
          setDialog(null);
        }}
        onConfirmed={async () => {
          if (!pending) return;
          const problem = await issue(pending);
          if (problem) {
            // Back to the form with the server's answer (e.g. someone else credited the invoice meanwhile).
            setDialog("form");
            toast(problem.message, "error");
          }
        }}
      />
    </>
  );
}

function CreditNoteDialog({
  open,
  invoice,
  onClose,
  submit,
}: {
  open: boolean;
  invoice: CreditableInvoice;
  onClose: () => void;
  submit: (input: { amountPence: number; reason: string }) => Promise<Problem>;
}): React.JSX.Element {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<NonNullable<Problem> | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  const length = codePoints(reason.trim());

  async function send(): Promise<void> {
    const pence = parseAmount(amount, invoice.currency);
    const problem: Problem =
      pence === null
        ? {
            message: `Enter an amount in ${amountUnit(invoice.currency)}, like 19.00.`,
            on: "amount",
          }
        : creditReasonProblem(reason)
          ? { message: creditReasonProblem(reason) ?? "", on: "reason" }
          : null;
    if (problem || pence === null) {
      setError(problem);
      setTries((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      let refused: Problem;
      try {
        refused = await submit({ amountPence: pence, reason });
      } catch (err) {
        refused = { message: issueLostMessage(err), on: "amount" };
      }
      if (refused) {
        setError(refused);
        setTries((n) => n + 1);
        return;
      }
      setAmount("");
      setReason("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={`Credit note for ${invoice.number}`}
      description={`${invoice.shop} · invoice total ${invoice.amount}. The invoice stays as issued; the credit note corrects it and gets its own number.`}
      initialFocus={field}
      footer={
        <Button
          block
          celebrate={false}
          type="submit"
          form={formId}
          loading={busy}
          disabled={amount.trim() === "" || length === 0}
          data-testid="credit-note-confirm"
        >
          Continue
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void send();
        }}
      >
        <TextField
          ref={field}
          label={amountLabel("Amount to credit", invoice.currency)}
          hint="VAT included when the invoice carried VAT; credited at the invoice's own rate."
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setError(null);
          }}
          error={error?.on === "amount" ? error.message : undefined}
          errorKey={tries}
          data-testid="credit-note-amount"
        />
        <div className="flex flex-col gap-2">
          <TextArea
            label="Reason"
            hint={`${String(CREDIT_NOTE_REASON.min)} to ${String(CREDIT_NOTE_REASON.max)} characters. Printed on the credit note.`}
            rows={3}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
            }}
            error={error?.on === "reason" ? error.message : undefined}
            errorKey={tries}
            data-testid="credit-note-reason"
          />
          <span
            className={
              length > CREDIT_NOTE_REASON.max
                ? "text-small text-danger tabular-nums"
                : "text-small text-ink-2 tabular-nums"
            }
          >
            {length} / {CREDIT_NOTE_REASON.max}
          </span>
        </div>
      </form>
    </ResponsiveDialog>
  );
}

const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

function CreditStepUpDialog({
  open,
  invoiceId,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  invoiceId: string;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [blocked, setBlocked] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();

  async function confirm(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    let confirming = false;
    try {
      const res = withPasskey
        ? await proveWithPasskey((proof) => stepUpForCreditNoteAction({ invoiceId, ...proof }))
        : await stepUpForCreditNoteAction({ invoiceId, code });
      if (!res.ok) {
        // P5-07: a passkey refusal is said on the field; only "no authenticator" goes to Security settings.
        if (res.error.code === "FORBIDDEN" && !withPasskey) setBlocked(res.error.message);
        else setError(res.error.fieldErrors?.["code"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setCode("");
      setError(undefined);
      confirming = true;
      await onConfirmed();
    } catch (err) {
      // The code check got no answer: say so. The issue itself got none: it may have committed (S2).
      setError(confirming ? issueLostMessage(err) : thrownErrorMessage(err));
      setTries((n) => n + 1);
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  }

  return (
    <ResponsiveDialog
      open={open}
      onClose={() => {
        setCode("");
        setError(undefined);
        onClose();
      }}
      title="Confirm it's you"
      description="A credit note is a legal record and can't be changed. Enter the code from your authenticator app."
      initialFocus={field}
      footer={
        blocked ? (
          <Link href="/staff/security" className={buttonClasses({ block: true })}>
            Open Security settings
          </Link>
        ) : (
          <Button
            block
            celebrate={false}
            type="submit"
            form={formId}
            loading={busy}
            disabled={code.length !== 6 || passkeyBusy}
            data-testid="credit-note-step-up-confirm"
          >
            Confirm and issue
          </Button>
        )
      }
    >
      {blocked ? (
        <p role="alert" className="text-body" data-testid="credit-note-step-up-blocked">
          {blocked}
        </p>
      ) : (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 6 && !busy && !passkeyBusy) void confirm();
          }}
          className="flex flex-col gap-3"
        >
          <TextField
            ref={field}
            label="Authenticator code"
            hint={STEP_UP_CODE_HINT}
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
            data-testid="credit-note-step-up-code"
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
              data-testid="credit-note-step-up-passkey"
            >
              Use a passkey
            </Button>
          ) : null}
        </form>
      )}
    </ResponsiveDialog>
  );
}

/** The latest credit notes with their PDFs (admin owner/finance); a PDF still being made, or failed, says so. */
export function CreditNotesList({ notes }: { notes: CreditNoteRowView[] }): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  // Fetched in the page (fix-qa-1212 Admin 1): not ready → "being prepared" beside it; failed → Try again.
  const link = (r: CreditNoteRowView): React.JSX.Element => (
    <FileDownloadButton
      href={`/api/admin/credit-notes/${r.id}`}
      ariaLabel={`Download credit note ${r.number} (PDF)`}
      testId={r.pdfReady ? "credit-note-download" : "credit-note-preparing"}
      retry
      {...(r.pdfReady
        ? {}
        : { className: "hit-44 text-small text-ink-2 underline underline-offset-2" })}
    >
      {r.pdfReady ? (
        <>
          <Icon icon={Download} size={16} />
          PDF
        </>
      ) : (
        "PDF being prepared"
      )}
    </FileDownloadButton>
  );
  const columns: ReadonlyArray<Column<CreditNoteRowView>> = [
    {
      key: "number",
      header: "Credit note",
      width: "10rem",
      cell: (r) => <span className="font-mono">{r.number}</span>,
    },
    {
      key: "invoice",
      header: "Invoice",
      width: "9rem",
      cell: (r) => <span className="font-mono">{r.invoiceNumber}</span>,
    },
    {
      key: "shop",
      header: "Shop",
      width: "30%",
      cell: (r) => <span className="block truncate">{r.shop}</span>,
    },
    { key: "issued", header: "Issued", width: "8rem", cell: (r) => r.issued },
    {
      key: "amount",
      header: "Credited",
      width: "7rem",
      numeric: true,
      align: "right",
      cell: (r) => r.amount,
    },
    { key: "pdf", header: "Download", width: "10rem", cell: link },
  ];
  const empty = (
    <EmptyState
      title="No credit notes yet"
      message="Issue one from an invoice above to correct it."
    />
  );
  return (
    <SettingsCard
      title="Credit notes"
      description="The latest 50, newest first."
      testId="credit-notes"
    >
      {notes.length === 0 ? (
        empty
      ) : desktop ? (
        <Table
          caption="Latest credit notes"
          columns={columns}
          rows={notes}
          rowKey={(r) => r.id}
          rowAttrs={(r) => ({ "data-testid": "credit-note-row", "data-credit-note-id": r.id })}
          empty={empty}
        />
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
        // hydrated, so a press on a card before that waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Latest credit notes"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {notes.map((r) => (
            <li
              key={r.id}
              className="border-line flex flex-col gap-1 border-b pb-3 last:border-b-0 last:pb-0"
              data-testid="credit-note-row"
              data-credit-note-id={r.id}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{r.number}</span>
                <span className="tabular-nums">{r.amount}</span>
              </div>
              <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                {r.invoiceNumber} · {r.shop} · {r.issued}
              </span>
              <div>{link(r)}</div>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}
