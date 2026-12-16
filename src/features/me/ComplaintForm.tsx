"use client";

import { CheckCircle2 } from "lucide-react";
import { useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { TextArea } from "@/components/ui/TextField";
import { withNetworkGuard } from "@/features/auth/network";
import {
  COMPLAINT,
  COMPLAINT_ABOUT,
  COMPLAINT_MESSAGES,
  type ComplaintAbout,
  cleanComplaintText,
  complaintReference,
  complaintTextLength,
} from "@/lib/complaints-base";
import { formatDate } from "@/lib/format-date";
import { useHydrated } from "@/lib/use-hydrated";
import { makeComplaintAction } from "./actions";

type Errors = { about?: string; details?: string };

const ABOUT_OPTIONS = COMPLAINT.abouts.map((value) => ({ value, label: COMPLAINT_ABOUT[value] }));

/**
 * Me → Privacy and data → Make a complaint about my data (P5-01 step E, C-314; COMPLAINTS_PROCESS §2). What it is
 * about, what happened (10–2,000 characters, counted as the server counts them), and what happens next; once sent,
 * the reference and the acknowledgement date. Every limit is the server's too (the form only mirrors them).
 */
export function ComplaintForm(): React.JSX.Element {
  const hydrated = useHydrated();
  const busy = useRef(false);
  const [about, setAbout] = useState<ComplaintAbout | "">("");
  const [details, setDetails] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [tries, setTries] = useState(0);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; ackDueAt: string } | null>(null);

  const length = complaintTextLength(cleanComplaintText(details));

  function check(): Errors {
    const out: Errors = {};
    if (!about) out.about = "Please choose what it's about.";
    if (length < COMPLAINT.minChars) out.details = COMPLAINT_MESSAGES.tooShort;
    else if (length > COMPLAINT.maxChars) out.details = COMPLAINT_MESSAGES.tooLong;
    return out;
  }

  async function send(): Promise<void> {
    if (busy.current) return;
    const found = check();
    setErrors(found);
    setTries((t) => t + 1);
    if (found.about || found.details || !about) return;
    busy.current = true;
    setSending(true);
    setFailure(null);
    const res = await withNetworkGuard(() => makeComplaintAction({ about, details }));
    busy.current = false;
    setSending(false);
    if (!res.ok) {
      setFailure(res.message);
      return;
    }
    if (!res.value.ok) {
      const { error } = res.value;
      const fromServer: Errors = {};
      const aboutError = error.fieldErrors?.about?.[0];
      const detailsError = error.fieldErrors?.details?.[0];
      if (aboutError) fromServer.about = aboutError;
      if (detailsError) fromServer.details = detailsError;
      if (fromServer.about || fromServer.details) setErrors(fromServer);
      else setFailure(error.message);
      return;
    }
    setSent(res.value.data);
  }

  if (sent) {
    return (
      <Card className="flex flex-col gap-3 p-5 sm:p-6" data-testid="complaint-sent">
        <h2 className="text-h3 flex items-center gap-2" role="status">
          <Icon icon={CheckCircle2} size={24} className="text-success" /> Complaint sent
        </h2>
        <p className="text-body">
          Your reference is{" "}
          <span className="font-semibold tabular-nums" data-testid="complaint-reference">
            {complaintReference(sent.id)}
          </span>
          .
        </p>
        <p className="text-body text-ink-2">
          We&apos;ll acknowledge it in writing by {formatDate(new Date(sent.ackDueAt))}, then tell
          you what we found and what we&apos;ve done. It also shows on Privacy and data.
        </p>
        <TransitionLink
          href="/me/privacy"
          direction="back"
          className="hit-44 text-body self-start font-semibold underline underline-offset-2"
          data-testid="complaint-back"
        >
          Back to Privacy and data
        </TransitionLink>
      </Card>
    );
  }

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Select
        label="What is it about?"
        name="about"
        value={about}
        placeholder="Choose one"
        options={ABOUT_OPTIONS}
        onChange={(e) => {
          setAbout(e.target.value as ComplaintAbout);
        }}
        error={errors.about}
        errorKey={tries}
        data-testid="complaint-about"
      />
      <TextArea
        label="What happened?"
        name="details"
        rows={6}
        value={details}
        maxLength={COMPLAINT.maxChars * 2}
        onChange={(e) => {
          setDetails(e.target.value);
        }}
        hint={`${String(length)} / ${COMPLAINT.maxChars.toLocaleString("en-GB")}`}
        error={errors.details}
        errorKey={tries}
        data-testid="complaint-details"
      />
      <div className="text-small text-ink-2 flex flex-col gap-1">
        <p className="text-body text-ink font-semibold">What happens next</p>
        <p>
          We acknowledge your complaint in writing within {COMPLAINT.ackDays} days, look into it,
          and tell you the outcome without undue delay.
        </p>
        <p>
          If you&apos;re not happy with our answer, you can complain to the Information
          Commissioner&apos;s Office (ico.org.uk).
        </p>
      </div>
      <div>
        <Button
          type="submit"
          variant="orbit"
          loading={sending}
          disabled={!hydrated}
          data-testid="complaint-send"
        >
          Send complaint
        </Button>
      </div>
      <p role="alert" className="text-danger text-small empty:sr-only">
        {failure ?? ""}
      </p>
    </form>
  );
}
