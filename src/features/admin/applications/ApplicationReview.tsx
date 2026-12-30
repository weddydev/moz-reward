"use client";

import { ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import type { ActivationInput, PlanType } from "@/lib/billing";
import type { TemplateId } from "@/lib/loyalty/programme";
import type { Currency } from "@/lib/money";
import { type PlanPrices, planPrice } from "@/lib/plan-prices";
import { useHydrated } from "@/lib/use-hydrated";
import { activationDefaults, amountProblem, checklist, parseAmount } from "../billing-view";
import { activateApplicationAction } from "./actions";
import { ActivationChecklist } from "./ActivationChecklist";
import { RejectDialog, StepUpDialog } from "./ActivationDialogs";
import { ActivationFields, type ActivationValues } from "./ActivationFields";

/** A step-up grant lasts 5 minutes on the server (STEP_UP_GRANT_SEC); the page asks again a minute early. */
const GRANT_MS = 4 * 60_000;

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
  taxNumber: "taxNumber",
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
  currency,
  prices,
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
  /** The currency of the country applied from. */
  currency: Currency;
  /** What the amount starts from outside the UK (IC-5). */
  prices: PlanPrices;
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
  const defaults = activationDefaults(appliedPlan, today, planPrice(appliedPlan, currency, prices));
  const [values, setValues] = useState<ActivationValues>({
    ...defaults,
    method: "bank_transfer",
    reference: "",
    template: initialTemplate,
    tagUid: "",
    taxNumber: "",
  });
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"step-up" | "reject" | null>(null);
  const confirmedAt = useRef(0);

  const {
    plan,
    startsOn,
    expiresOn,
    amount,
    method,
    reference,
    paidOn,
    template,
    tagUid,
    taxNumber,
  } = values;
  const items = checklist({
    settingsReady,
    currency,
    amount,
    paidOn,
    startsOn,
    expiresOn,
    plan,
    tagUid,
  });
  const change = (patch: Partial<ActivationValues>, key: string): void => {
    setValues((v) => ({ ...v, ...patch }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setFormError(null);
  };

  const input = (): ActivationInput | null => {
    const amountPence = parseAmount(amount, currency);
    if (amountPence === null) {
      setErrors({ amount: amountProblem(currency, 19) });
      setTries((n) => n + 1);
      return null;
    }
    return {
      applicationId,
      plan,
      startsOn,
      expiresOn: plan === "lifetime" ? null : expiresOn || null,
      payment: {
        amountPence,
        shownCurrency: currency,
        method,
        reference: reference.trim() || null,
        paidOn,
      },
      template,
      tagUid,
      // Never sent for a UK shop, which has no such field.
      ...(currency === "GBP" ? {} : { taxNumber }),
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
      data-sticky-actions=""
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
                <ActivationFields
                  values={values}
                  currency={currency}
                  prices={prices}
                  today={today}
                  errors={errors}
                  tries={tries}
                  onChange={change}
                />
              </fieldset>
            </form>
          </SettingsCard>
        </div>
      ) : null}
      <ActivationChecklist id={`${formId}-checklist`} items={items} canActivate={canActivate} />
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
          onStale={(message) => {
            // The refresh swaps the actions for the outcome; the toast keeps the reason in view after it.
            setDialog(null);
            setFormError(message);
            toast(message, "info");
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
