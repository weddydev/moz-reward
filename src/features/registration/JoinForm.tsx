"use client";

import { Send, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Turnstile } from "@/components/security/Turnstile";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { noticeClass } from "@/features/auth/AuthCard";
import { networkErrorMessage } from "@/features/auth/network";
import { PreparingHint } from "@/features/auth/PreparingHint";
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import { currencyOf } from "@/lib/money";
import { NO_PLAN_PRICES, type PlanPrices } from "@/lib/plan-prices";
import type { ApplicationField, PlanChoice } from "@/lib/registration-fields";
import { useHydrated } from "@/lib/use-hydrated";
import { findJoinPostcodeAction, submitApplicationAction } from "./actions";
import {
  AddressFields,
  BusinessFields,
  CountryField,
  type FieldBinding,
  LinkFields,
  TermsField,
  type TextFieldName,
} from "./JoinFields";
import { JoinResult } from "./JoinResult";
import { PlanCards } from "./PlanCards";

const TEXT_FIELDS: readonly TextFieldName[] = [
  "businessName",
  "tradingName",
  "category",
  "ownerName",
  "email",
  "phone",
  "addressLine1",
  "addressLine2",
  "town",
  "postcode",
  "googleBusinessLink",
  "companiesHouseNumber",
];
/** The order fields appear in, so focus goes to the first one that needs fixing. */
const FIELD_ORDER: readonly ApplicationField[] = [
  "businessName",
  "tradingName",
  "category",
  "ownerName",
  "email",
  "phone",
  "country",
  "addressLine1",
  "addressLine2",
  "town",
  "postcode",
  "pin",
  "googleBusinessLink",
  "companiesHouseNumber",
  "plan",
  "termsAccepted",
];

const FIND_MESSAGES = {
  invalid: "Enter a full UK postcode, like NW1 7JR.",
  not_found: "We couldn't find that postcode. Check it and try again.",
  unavailable:
    "We can't look up postcodes right now. You can still send your application without the pin.",
} as const;

/**
 * The `/join` application form (P2-08, PRODUCT §15, DESIGN §15 screen 14). Every rule is checked on the server,
 * which answers with all the bad fields at once; the form keeps every value through any refusal. The text fields,
 * the category and the plan are uncontrolled (read from the form on submit), so anything typed or chosen before the
 * page hydrates is kept (a controlled field would be reset by hydration; CI 46891063976). Turnstile runs in
 * the background (interaction-only): a submit made before its token arrives waits and sends itself when it
 * does. A token is single-use, so every attempt re-arms the widget. One submission id per page load: a double
 * submit (or a retried request) can only ever add one application. `termsVersion` is the Shop Terms version the
 * page showed (rendered on the server, P5-05 C-132): sent with the answers, so an agreement to an earlier wording is
 * refused rather than recorded against the new one.
 */
export function JoinForm({
  termsVersion,
  countries = ["GB"],
  prices = NO_PLAN_PRICES,
}: {
  termsVersion: string;
  /** DI-01: the countries the server offers this request (the UK alone unless SHOP_COUNTRIES names more). */
  countries?: readonly CountryCode[];
  /** IC-5: the saved plan prices outside the UK. */
  prices?: PlanPrices;
}): React.JSX.Element {
  const ids = {
    form: useId(),
    error: useId(),
    plan: useId(),
    preparing: useId(),
  };
  const hydrated = useHydrated();
  const [submissionId] = useState(() => crypto.randomUUID());
  const [terms, setTerms] = useState(false);
  const [country, setCountry] = useState<CountryCode>("GB");
  const [pin, setPin] = useState<LngLat | null>(null);
  const [found, setFound] = useState<LngLat | null>(null);
  const [finding, setFinding] = useState(false);
  const [postcodeNote, setPostcodeNote] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ApplicationField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<{
    status: "received" | "already_received";
    email: string;
  } | null>(null);
  const token = useRef("");
  const sendOnToken = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const focusFirst = useRef<ApplicationField | null>(null);
  // Outside the UK there is no lookup: the map opens on the country's centre and the pin is required (DI-01).
  const centre = pin ?? found ?? (country === "GB" ? null : COUNTRIES[country].centre);

  /** A new country: its own rules from scratch (back to the UK, the postcode lookup runs again). */
  function chooseCountry(next: CountryCode) {
    if (next === country) return;
    setCountry(next);
    setPin(null);
    setFound(null);
    setPostcodeNote(null);
    // IC-4: the terms box says "18 or over" outside the UK, so a tick never carries over to other words.
    if ((next === "GB") !== (country === "GB")) setTerms(false);
    setErrors(
      ({ country: _c, postcode: _p, pin: _q, phone: _f, companiesHouseNumber: _n, ...rest }) =>
        rest,
    );
  }

  /** Typing in a field clears its message (the value itself lives in the input). */
  const clear = (key: TextFieldName) => () => {
    if (errors[key]) setErrors(({ [key]: _gone, ...rest }) => rest);
  };

  const input = (name: TextFieldName): HTMLInputElement | HTMLSelectElement | null =>
    formRef.current?.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`) ??
    null;

  /** The form's current values (uncontrolled fields). */
  function readFields(): Record<TextFieldName, string> & { plan: PlanChoice } {
    const data = new FormData(formRef.current ?? undefined);
    const text = (k: string): string => {
      const v = data.get(k);
      return typeof v === "string" ? v : "";
    };
    const out = Object.fromEntries(TEXT_FIELDS.map((k) => [k, text(k)])) as Record<
      TextFieldName,
      string
    >;
    return { ...out, plan: text("plan") === "lifetime" ? "lifetime" : "monthly" };
  }

  function onToken(value: string) {
    token.current = value;
    if (!sendOnToken.current) return;
    sendOnToken.current = false;
    setWaiting(false);
    if (value) formRef.current?.requestSubmit();
    else setFormError("The security check didn't load. Please refresh the page and try again.");
  }

  async function find(): Promise<boolean> {
    setPostcodeNote(null);
    if (errors.postcode || errors.pin) {
      setErrors(({ postcode: _p, pin: _q, ...rest }) => rest);
    }
    setFinding(true);
    try {
      const res = await findJoinPostcodeAction({ postcode: input("postcode")?.value ?? "" });
      if (!res.ok) {
        setPostcodeNote(res.error.message);
        return false;
      }
      const answer = res.data;
      if (answer.kind === "found") {
        const box = input("postcode");
        if (box) box.value = answer.postcode;
        setFound(answer.centre);
        setPin(null);
        return true;
      }
      setPostcodeNote(FIND_MESSAGES[answer.kind]);
      return false;
    } catch {
      setPostcodeNote(FIND_MESSAGES.unavailable);
      return false;
    } finally {
      setFinding(false);
    }
  }

  function showErrors(next: Partial<Record<ApplicationField, string>>) {
    setErrors(next);
    setAttempt((a) => a + 1);
    focusFirst.current = FIELD_ORDER.find((f) => next[f]) ?? null;
  }

  // After the render that shows the messages: focus the first field to fix (scrolls it into view).
  useEffect(() => {
    const first = focusFirst.current;
    if (!first) return;
    focusFirst.current = null;
    formRef.current
      ?.querySelector<HTMLElement>(`[data-field="${first}"] input, [data-field="${first}"] select`)
      ?.focus();
  }, [attempt]);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const spent = token.current;
    if (!spent) {
      // The background check hasn't finished: send as soon as it does.
      sendOnToken.current = true;
      setWaiting(true);
      setFormError(null);
      return;
    }
    token.current = "";
    setBusy(true);
    setFormError(null);
    const fields = readFields();
    let res: Awaited<ReturnType<typeof submitApplicationAction>>;
    try {
      res = await submitApplicationAction({
        ...fields,
        submissionId,
        // Sent only while the form offers a choice: a UK-only page sends exactly what it always has.
        ...(countries.length > 1 ? { country } : {}),
        pin,
        termsAccepted: terms,
        termsVersion,
        turnstileToken: spent,
      });
    } catch {
      setBusy(false);
      setRound((r) => r + 1);
      setFormError(networkErrorMessage());
      setAttempt((a) => a + 1);
      return;
    }
    setBusy(false);
    if (res.ok) {
      setResult({ status: res.data.status, email: fields.email.trim() });
      return;
    }
    setRound((r) => r + 1); // the token was spent: re-arm the check
    const fieldErrors = res.error.fieldErrors;
    if (fieldErrors && Object.keys(fieldErrors).length > 0) {
      const next: Partial<Record<ApplicationField, string>> = {};
      for (const [k, v] of Object.entries(fieldErrors)) next[k as ApplicationField] = v[0] ?? "";
      setFormError(Object.keys(next).length > 1 ? "Please check the highlighted fields." : null);
      showErrors(next);
      return;
    }
    setFormError(res.error.message);
    setAttempt((a) => a + 1);
  }

  // The answer stands alone in the card: the form's heading and intro go with the form (DR-M4).
  if (result) return <JoinResult status={result.status} email={result.email} />;

  const field: FieldBinding = (name) => ({
    name,
    onChange: clear(name),
    error: errors[name],
    errorKey: attempt,
  });

  return (
    <>
      <h2 className="text-h1">Apply to join Moz Rewards</h2>
      <p className="text-ink-2 mt-2">
        Tell us about your business. We&apos;ll review your application and set up your shop.
      </p>
      <form
        ref={formRef}
        id={ids.form}
        noValidate
        onSubmit={(e) => void submit(e)}
        aria-describedby={formError ? ids.error : undefined}
        className="mt-6 flex flex-col gap-5"
        data-testid="join-form"
      >
        <BusinessFields field={field} country={country} />
        <AddressFields
          field={field}
          country={country}
          countryField={
            countries.length > 1 ? (
              <CountryField
                countries={countries}
                country={country}
                onCountry={chooseCountry}
                error={errors.country}
                errorKey={attempt}
              />
            ) : null
          }
          hydrated={hydrated}
          finding={finding}
          onFind={() => void find()}
          postcodeNote={postcodeNote}
          centre={centre}
          onPinMove={(c) => {
            setPin(c);
            if (errors.pin) setErrors(({ pin: _p, ...rest }) => rest);
          }}
          pinError={errors.pin}
        />
        <LinkFields field={field} country={country} />

        <div data-field="plan">
          <PlanCards
            error={errors.plan}
            errorId={ids.plan}
            currency={currencyOf(country)}
            prices={prices}
          />
        </div>

        <TermsField
          country={country}
          checked={terms}
          onCheckedChange={(v) => {
            setTerms(v);
            if (errors.termsAccepted) setErrors(({ termsAccepted: _t, ...rest }) => rest);
          }}
          error={errors.termsAccepted}
        />

        <Turnstile key={round} action="shop-application" onToken={onToken} />

        {formError ? (
          <p
            id={ids.error}
            role="alert"
            className="text-danger text-small"
            data-testid="join-error"
          >
            {formError}
          </p>
        ) : null}

        <div className="flex flex-col gap-3">
          <Button
            type="submit"
            block
            // Room around words that wrap at a larger text size, as AuthCard's WRAPS (one line normally: no change).
            className="px-4! py-2!"
            loading={busy || waiting}
            disabled={!hydrated}
            aria-describedby={hydrated ? undefined : ids.preparing}
            // DR-M2: the pre-hydration lock keeps full strength (molten.css `.m-btn:disabled`); only the cursor waits.
            data-hydrating={hydrated ? undefined : ""}
            icon={<Icon icon={Send} size={18} />}
            data-testid="join-submit"
          >
            {waiting ? "Checking…" : "Submit application"}
          </Button>
          <PreparingHint id={ids.preparing} hydrated={hydrated} />
          <p className={`${noticeClass} text-small flex items-center gap-2`}>
            <Icon icon={ShieldCheck} size={20} className="text-gold-deep" />
            We review every application and email you with the outcome.
          </p>
        </div>
      </form>
    </>
  );
}
