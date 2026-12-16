"use client";

import { CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Turnstile } from "@/components/security/Turnstile";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextArea } from "@/components/ui/TextField";
import { PolicyLinkNewTab } from "@/features/legal/PolicyLinkNewTab";
import { callAction } from "@/features/offers/call-action";
import { REPORTING_PATH } from "@/lib/legal-paths";
import { REPORT_ACKNOWLEDGEMENT } from "@/lib/moderation/notices";
import {
  REPORT_DETAILS_MAX,
  REPORT_REASONS,
  type ReportKind,
  type ReportReason,
} from "@/lib/moderation/policy";
import { reportAction } from "./report-action";
import { REPORT_REASON_LABELS, reportFormProblems, reportSheetTitle } from "./view";

/** What is reported: a listing, an offer or feedback by id; a seller by public code (plan §5, D6). */
export type ReportTarget =
  | { kind: "listing"; targetId: string }
  | { kind: "offer"; targetId: string }
  | { kind: "seller"; sellerCode: string }
  | { kind: "feedback"; targetId: string; shopId: string };

/** Turnstile action name for reports (SECURITY §6; the server checks it). */
const TURNSTILE_ACTION = "report";

type Problems = { reason?: string; details?: string };

/**
 * The report sheet (P4-04 plan §5; PRODUCT §13, §16; COMPLIANCE §4): a reason (required, the target's own list),
 * optional details (≤ 500, with a counter) and the security check; sent, it turns into the acknowledgement with the
 * review timeframe, which the inbox gets too in the same transaction. A repeat report gets the same answer. A sheet on
 * phones, a modal from the desktop breakpoint; Back closes it (plan §9).
 */
export function ReportSheet({
  target,
  open,
  onClose,
}: {
  target: ReportTarget;
  open: boolean;
  onClose: () => void;
}): React.JSX.Element {
  // Each opening is a fresh form: `run` keys it, and `sent` belongs to the opening that sent.
  const [run, setRun] = useState(open ? 1 : 0);
  const [wasOpen, setWasOpen] = useState(open);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRun((n) => n + 1);
      setSent(false);
    }
  }
  return (
    <ResponsiveDialog
      open={open}
      onClose={onClose}
      historyBack
      title={sent ? "Report sent" : reportSheetTitle(target.kind)}
      description={
        sent ? undefined : "Tell us what's wrong. The person you report won't know it was you."
      }
      footer={
        sent ? (
          <Button block celebrate={false} onClick={onClose} data-testid="report-done">
            Done
          </Button>
        ) : (
          <Button
            type="submit"
            form="report-form"
            block
            celebrate={false}
            loading={pending}
            data-testid="report-send"
          >
            Send report
          </Button>
        )
      }
    >
      {sent ? (
        <div className="flex flex-col items-start gap-3" data-testid="report-ack" role="status">
          <Icon icon={CircleCheck} size={32} className="text-success" />
          <p className="text-body">{REPORT_ACKNOWLEDGEMENT}</p>
          <p className="text-small text-ink-2">
            We&apos;ve put this in your inbox too, and the outcome will arrive there.
          </p>
          <ReportPolicyLink />
        </div>
      ) : open ? (
        <div className="flex flex-col gap-4">
          <ReportForm
            key={run}
            target={target}
            pending={pending}
            setPending={setPending}
            onSent={() => {
              setSent(true);
            }}
          />
          <ReportPolicyLink />
        </div>
      ) : null}
    </ResponsiveDialog>
  );
}

/** P4-05: the Reporting and complaints page, in a new tab so the open sheet keeps the report. */
function ReportPolicyLink(): React.JSX.Element {
  return (
    <p className="text-small text-ink-2">
      Read{" "}
      <PolicyLinkNewTab href={REPORTING_PATH} testId="report-policy">
        how we handle reports and appeals
      </PolicyLinkNewTab>
      .
    </p>
  );
}

function ReportForm({
  target,
  pending,
  setPending,
  onSent,
}: {
  target: ReportTarget;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onSent: () => void;
}): React.JSX.Element {
  const kind: ReportKind = target.kind;
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [problems, setProblems] = useState<Problems>({});
  const reasonError = useId();
  const [formError, setFormError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  // A Turnstile token is single-use: a refused send mounts a fresh check.
  const [checkRound, setCheckRound] = useState(0);
  const inFlight = useRef(false);
  const detailsLength = Array.from(details).length;

  async function submit(e: React.SubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    const found = reportFormProblems({ kind, reason, details });
    setProblems(found);
    if (found.reason || found.details || reason === null) return;
    if (!token) {
      setFormError("Please wait for the security check to finish.");
      return;
    }
    inFlight.current = true;
    setPending(true);
    const res = await callAction(() =>
      reportAction({ ...target, reason, details, turnstileToken: token }),
    );
    inFlight.current = false;
    setPending(false);
    if (res.ok) {
      onSent();
      return;
    }
    const fields = res.error.fieldErrors ?? {};
    const fromServer: Problems = {};
    if (fields.reason?.[0]) fromServer.reason = fields.reason[0];
    if (fields.details?.[0]) fromServer.details = fields.details[0];
    setProblems(fromServer);
    if (!fromServer.reason && !fromServer.details) setFormError(res.error.message);
    setToken("");
    setCheckRound((n) => n + 1);
  }

  return (
    <form
      id="report-form"
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(e) => void submit(e)}
      aria-busy={pending}
      data-testid="report-form"
    >
      <fieldset
        className="flex flex-col gap-3"
        aria-describedby={problems.reason ? reasonError : undefined}
      >
        <legend className="text-body mb-3 font-semibold">What&apos;s the problem?</legend>
        {/* The legend names the group (one name, read once): plain chips, not a second labelled ChipGroup. */}
        <div className="flex flex-wrap gap-2">
          {REPORT_REASONS[kind].map((r) => (
            <Chip
              key={r}
              selected={reason === r}
              onToggle={() => {
                setReason(r);
                setProblems(({ reason: _gone, ...rest }) => rest);
              }}
            >
              {REPORT_REASON_LABELS[r]}
            </Chip>
          ))}
        </div>
        {problems.reason ? (
          <p
            id={reasonError}
            role="alert"
            className="text-small text-danger"
            data-testid="report-reason-error"
          >
            {problems.reason}
          </p>
        ) : null}
      </fieldset>
      <TextArea
        label="More details (optional)"
        dir="auto"
        value={details}
        maxLength={REPORT_DETAILS_MAX}
        hint={`${String(detailsLength)} / ${String(REPORT_DETAILS_MAX)}`}
        error={problems.details}
        onChange={(e) => {
          setDetails(e.target.value);
        }}
        data-testid="report-details"
      />
      <Turnstile key={checkRound} action={TURNSTILE_ACTION} onToken={setToken} />
      {formError ? (
        <p role="alert" className="text-small text-danger" data-testid="report-error">
          {formError}
        </p>
      ) : null}
      {pending ? (
        <p className="sr-only" role="status">
          Sending your report…
        </p>
      ) : null}
    </form>
  );
}
