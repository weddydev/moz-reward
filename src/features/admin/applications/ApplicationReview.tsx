"use client";

import { Check, Circle, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { type ActivationInput, type PlanType, REJECTION_REASON } from "@/lib/billing";
import { TEMPLATE_IDS, TEMPLATES, type TemplateId } from "@/lib/loyalty/programme";
import { useHydrated } from "@/lib/use-hydrated";
import { activationDefaults, checklist, parsePounds } from "../billing-view";
import {
  activateApplicationAction,
  rejectApplicationAction,
  stepUpForActivationAction,
} from "./actions";

type Method = ActivationInput["payment"]["method"];

const METHODS: ReadonlyArray<{ value: Method; label: string }> = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "card", label: "Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

/** A step-up grant lasts 5 minutes on the server (STEP_UP_GRANT_SEC); the page asks again a minute early. */
const GRANT_MS = 4 * 60_000;

/** Six digits from an authenticator app, as typed. */
const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

/** Which field each service or schema refusal belongs to (`payment.paidOn` from the schema, `paidOn` from the rules). */
const FIELD_OF: Readonly<Record<string, string>> = {
  plan: "plan",
  startsOn: "startsOn",
  expiresOn: "expiresOn",
  paidOn: "paidOn",
  "payment.paidOn": "paidOn",
  "payment.amountPence": "amount",
  "payment.method": "method",
  "payment.reference": "reference",
  tagUid: "tagUid",
  template: "template",
};

/**
 * Screen 20's working half (P2-09, DESIGN §15 screen 20): the activation panel (admin owner/finance), the
 * checklist it fills in, and the sticky actions (Activate; Reject for admin owner/support). Activating asks for a
 * code from the admin's authenticator app first (TOTP step-up bound to this application, DECISIONS 2 Dec Q1), then
 * records the payment, plan, shop, NFC tag, programme, owner invite and invoice in one go. Every refusal the service
 * gives lands on its field, or above the actions when it belongs to no field. The details and notes cards come in
 * as slots, so the grid places all of it: one column on phones (details, activation, checklist, notes) with the
 * actions stuck to the bottom, two from lg.
 */
export function ApplicationReview({
  applicationId,
  businessName,
  appliedPlan,
  template: initialTemplate,
  today,
  canActivate,
  canReject,
  settingsReady,
  canEditSettings,
  details,
  notes,
}: {
  applicationId: string;
  businessName: string;
  appliedPlan: PlanType;
  template: TemplateId;
  today: string;
  canActivate: boolean;
  canReject: boolean;
  settingsReady: boolean;
  canEditSettings: boolean;
  details: ReactNode;
  notes: ReactNode;
}): React.JSX.Element {
  const router = useRouter();
  const formId = useId();
  const hydrated = useHydrated();
  const defaults = activationDefaults(appliedPlan, today);
  const [plan, setPlan] = useState<PlanType>(defaults.plan);
  const [startsOn, setStartsOn] = useState(defaults.startsOn);
  const [expiresOn, setExpiresOn] = useState(defaults.expiresOn);
  const [amount, setAmount] = useState(defaults.amount);
  const [method, setMethod] = useState<Method>("bank_transfer");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(defaults.paidOn);
  const [template, setTemplate] = useState<TemplateId>(initialTemplate);
  const [tagUid, setTagUid] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"step-up" | "reject" | null>(null);
  const confirmedAt = useRef(0);

  const items = checklist({ settingsReady, amount, paidOn, startsOn, expiresOn, plan, tagUid });
  const clearErrors = (key: string): void => {
    setErrors((e) => ({ ...e, [key]: undefined }));
    setFormError(null);
  };

  const input = (): ActivationInput | null => {
    const amountPence = parsePounds(amount);
    if (amountPence === null) {
      setErrors({ amount: "Enter the amount paid in pounds, like 19.00." });
      setTries((n) => n + 1);
      return null;
    }
    return {
      applicationId,
      plan,
      startsOn,
      expiresOn: plan === "lifetime" ? null : expiresOn || null,
      payment: { amountPence, method, reference: reference.trim() || null, paidOn },
      template,
      tagUid,
    };
  };

  async function send(next: ActivationInput): Promise<void> {
    let res: Awaited<ReturnType<typeof activateApplicationAction>>;
    try {
      res = await activateApplicationAction(next);
    } catch {
      // Offline or a server error (CR-M1). A retry is safe: an activation that did go through answers CONFLICT.
      setFormError(networkErrorMessage());
      setTries((n) => n + 1);
      return;
    }
    if (res.ok) {
      toast(`${businessName} is live. Invoice ${res.data.invoiceNumber} is on its way.`, "success");
      router.refresh();
      return;
    }
    if (res.error.code === "MFA_REQUIRED") {
      confirmedAt.current = 0;
      setDialog("step-up");
      return;
    }
    const fields: Record<string, string | undefined> = {};
    for (const [key, messages] of Object.entries(res.error.fieldErrors ?? {})) {
      const field = FIELD_OF[key];
      if (field && !fields[field]) fields[field] = messages[0];
    }
    setErrors(fields);
    setFormError(Object.keys(fields).length > 0 ? null : res.error.message);
    setTries((n) => n + 1);
    if (res.error.code === "CONFLICT") router.refresh();
  }

  async function submit(): Promise<void> {
    setFormError(null);
    const next = input();
    if (!next) return;
    if (Date.now() - confirmedAt.current > GRANT_MS) {
      setDialog("step-up");
      return;
    }
    setBusy(true);
    try {
      await send(next);
    } finally {
      setBusy(false);
    }
  }

  async function confirmed(): Promise<void> {
    confirmedAt.current = Date.now();
    setDialog(null);
    const next = input();
    if (!next) return;
    setBusy(true);
    try {
      await send(next);
    } finally {
      setBusy(false);
    }
  }

  const actions = (
    <div
      className="sticky bottom-[var(--fixed-bottom)] z-10 lg:top-4 lg:bottom-auto lg:col-start-2 lg:row-start-2 lg:self-start"
      data-testid="application-actions"
      data-hydrating={hydrated ? undefined : ""}
    >
      <Card className="flex flex-col gap-3 p-4">
        {formError ? (
          <p role="alert" className="text-small text-danger" data-testid="activation-error">
            {formError}
            {canEditSettings && !settingsReady ? (
              <>
                {" "}
                <Link href="/admin/plans#invoice-details" className="font-semibold underline">
                  Set them on Plans &amp; payments
                </Link>
                .
              </>
            ) : null}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 lg:flex-col">
          {canActivate ? (
            <Button
              type="submit"
              form={formId}
              loading={busy}
              disabled={!hydrated}
              className="min-w-0 flex-1 lg:w-full"
              icon={<Icon icon={ShieldCheck} size={18} />}
              data-testid="activation-submit"
            >
              Activate shop
            </Button>
          ) : null}
          {canReject ? (
            <Button
              variant="ghost"
              className={canActivate ? "shrink-0 lg:w-full" : "min-w-0 flex-1 lg:w-full"}
              onClick={() => {
                setDialog("reject");
              }}
              icon={<Icon icon={X} size={18} />}
              data-testid="reject-open"
            >
              Reject
            </Button>
          ) : null}
        </div>
      </Card>
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 lg:col-start-1 lg:row-start-1">{details}</div>
      {canActivate ? (
        <div className="min-w-0 lg:col-start-1 lg:row-start-2">
          <SettingsCard
            title="Activate"
            description="Record the payment and set up the shop. The owner gets an invite email and the invoice follows."
            testId="activation-panel"
          >
            <form
              id={formId}
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) void submit();
              }}
            >
              {/* Disabled until hydrated (KI-137): text typed into the server HTML would be wiped by hydration. */}
              <fieldset
                disabled={!hydrated}
                data-hydrating={hydrated ? undefined : ""}
                className="contents"
              >
                <SegmentedControl
                  label="Plan"
                  options={[
                    { value: "monthly", label: "Monthly" },
                    { value: "lifetime", label: "Lifetime" },
                  ]}
                  value={plan}
                  onChange={(v) => {
                    const d = activationDefaults(v, today);
                    setPlan(v);
                    setExpiresOn(v === "monthly" ? expiresOn || d.expiresOn : "");
                    setAmount(d.amount);
                    clearErrors("plan");
                  }}
                />
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <TextField
                    label="Start date"
                    type="date"
                    value={startsOn}
                    onChange={(e) => {
                      setStartsOn(e.target.value);
                      clearErrors("startsOn");
                    }}
                    error={errors["startsOn"]}
                    errorKey={tries}
                    data-testid="activation-starts"
                  />
                  {plan === "monthly" ? (
                    <TextField
                      label="Expiry date"
                      type="date"
                      value={expiresOn}
                      onChange={(e) => {
                        setExpiresOn(e.target.value);
                        clearErrors("expiresOn");
                      }}
                      error={errors["expiresOn"]}
                      errorKey={tries}
                      data-testid="activation-expires"
                    />
                  ) : (
                    <p className="text-small text-ink-2 self-end pb-3">
                      A lifetime plan has no expiry.
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <TextField
                    label="Amount paid (£)"
                    inputMode="decimal"
                    autoComplete="off"
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      clearErrors("amount");
                    }}
                    error={errors["amount"]}
                    errorKey={tries}
                    data-testid="activation-amount"
                  />
                  <Select
                    label="Payment method"
                    options={METHODS}
                    value={method}
                    onChange={(e) => {
                      setMethod(e.target.value as Method);
                      clearErrors("method");
                    }}
                    error={errors["method"]}
                    errorKey={tries}
                    data-testid="activation-method"
                  />
                  <TextField
                    label="Payment reference (optional)"
                    autoComplete="off"
                    maxLength={80}
                    value={reference}
                    onChange={(e) => {
                      setReference(e.target.value);
                      clearErrors("reference");
                    }}
                    error={errors["reference"]}
                    errorKey={tries}
                    data-testid="activation-reference"
                  />
                  <TextField
                    label="Paid on"
                    type="date"
                    max={today}
                    value={paidOn}
                    onChange={(e) => {
                      setPaidOn(e.target.value);
                      clearErrors("paidOn");
                    }}
                    error={errors["paidOn"]}
                    errorKey={tries}
                    data-testid="activation-paid-on"
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Select
                    label="Loyalty template"
                    options={TEMPLATE_IDS.map((id) => ({ value: id, label: TEMPLATES[id].name }))}
                    value={template}
                    onChange={(e) => {
                      setTemplate(e.target.value as TemplateId);
                      clearErrors("template");
                    }}
                    error={errors["template"]}
                    errorKey={tries}
                    data-testid="activation-template"
                  />
                  <TextField
                    label="NFC tag ID"
                    hint="The ID printed on the tag, like 04A1B2C3D4E5F6."
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={64}
                    value={tagUid}
                    onChange={(e) => {
                      setTagUid(e.target.value);
                      clearErrors("tagUid");
                    }}
                    error={errors["tagUid"]}
                    errorKey={tries}
                    data-testid="activation-tag"
                  />
                </div>
              </fieldset>
            </form>
          </SettingsCard>
        </div>
      ) : null}
      <section
        aria-labelledby={`${formId}-checklist`}
        className="min-w-0 lg:col-start-2 lg:row-start-1 lg:self-start"
        data-testid="activation-checklist"
      >
        <Card className="flex flex-col gap-3 p-5">
          <h2 id={`${formId}-checklist`} className="text-h3">
            Checklist
          </h2>
          <ul className="flex flex-col gap-2">
            {(canActivate ? items : items.slice(0, 1)).map((item) => (
              <li
                key={item.key}
                className="text-body flex items-center gap-2"
                data-done={item.done ? "" : undefined}
              >
                <Icon
                  icon={item.done ? Check : Circle}
                  className={item.done ? "text-success shrink-0" : "text-ink-2 shrink-0"}
                />
                <span className={item.done ? undefined : "text-ink-2"}>
                  {item.label}
                  <span className="sr-only">{item.done ? ", done" : ", to do"}</span>
                </span>
              </li>
            ))}
          </ul>
          {!canActivate ? (
            <p className="text-small text-ink-2">
              An admin owner or finance activates the shop once the payment is in.
            </p>
          ) : null}
        </Card>
      </section>
      <div className="min-w-0 lg:col-start-1 lg:row-start-3">{notes}</div>
      {actions}
      <StepUpDialog
        open={dialog === "step-up"}
        applicationId={applicationId}
        onClose={() => {
          setDialog(null);
        }}
        onConfirmed={() => void confirmed()}
      />
      {canReject ? (
        <RejectDialog
          open={dialog === "reject"}
          applicationId={applicationId}
          businessName={businessName}
          onClose={() => {
            setDialog(null);
          }}
          onDone={() => {
            setDialog(null);
            toast("Application rejected. We've emailed the applicant.", "success");
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function StepUpDialog({
  open,
  applicationId,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  applicationId: string;
  onClose: () => void;
  onConfirmed: () => void;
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
      const res = await stepUpForActivationAction({ applicationId, code });
      if (!res.ok) {
        if (res.error.code === "FORBIDDEN") setBlocked(res.error.message);
        else setError(res.error.fieldErrors?.["code"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setCode("");
      setError(undefined);
      onConfirmed();
    } catch {
      // Offline or a server error (CR-M1).
      setError(networkErrorMessage());
      setTries((n) => n + 1);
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
      description="Activating a shop makes its owner. Enter the code from your authenticator app."
      initialFocus={field}
      footer={
        blocked ? (
          <Link href="/staff/security" className={buttonClasses({ block: true })}>
            Open Security settings
          </Link>
        ) : (
          <Button
            block
            type="submit"
            form={formId}
            loading={busy}
            disabled={code.length !== 6}
            data-testid="step-up-confirm"
          >
            Confirm and activate
          </Button>
        )
      }
    >
      {blocked ? (
        <p role="alert" className="text-body" data-testid="step-up-blocked">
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
            data-testid="step-up-code"
          />
        </form>
      )}
    </Modal>
  );
}

function RejectDialog({
  open,
  applicationId,
  businessName,
  onClose,
  onDone,
}: {
  open: boolean;
  applicationId: string;
  businessName: string;
  onClose: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const length = reason.trim().length;
  const fits = length >= REJECTION_REASON.min && length <= REJECTION_REASON.max;

  async function reject(): Promise<void> {
    setBusy(true);
    try {
      const res = await rejectApplicationAction({ applicationId, reason });
      if (!res.ok) {
        setError(res.error.fieldErrors?.["reason"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      setReason("");
      onDone();
    } catch {
      // Offline or a server error (CR-M1): the reason stays for a retry.
      setError(networkErrorMessage());
      setTries((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        setError(undefined);
        onClose();
      }}
      title={`Reject ${businessName}?`}
      description="The applicant gets an email with your reason, so write it for them."
      footer={
        <Button
          block
          variant="destructive"
          type="submit"
          form={formId}
          loading={busy}
          disabled={!fits}
          data-testid="reject-confirm"
        >
          Reject application
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (fits && !busy) void reject();
        }}
      >
        <TextArea
          label="Reason"
          hint={`${String(REJECTION_REASON.min)} to ${String(REJECTION_REASON.max)} characters.`}
          rows={4}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setError(undefined);
          }}
          error={error}
          errorKey={tries}
          data-testid="reject-reason"
        />
        <span
          className={
            length > REJECTION_REASON.max
              ? "text-small text-danger tabular-nums"
              : "text-small text-ink-2 tabular-nums"
          }
        >
          {length} / {REJECTION_REASON.max}
        </span>
      </form>
    </Modal>
  );
}
