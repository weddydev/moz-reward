"use client";

import { CheckCircle2, Search, Send, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Turnstile } from "@/components/security/Turnstile";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { noticeClass } from "@/features/auth/AuthCard";
import { networkErrorMessage } from "@/features/auth/network";
import { PreparingHint } from "@/features/auth/PreparingHint";
import { PinMap } from "@/features/settings/PinMap";
import type { LngLat } from "@/lib/geo";
import {
  APPLICATION_LIMITS,
  type ApplicationField,
  type PlanChoice,
} from "@/lib/registration-fields";
import { SHOP_CATEGORIES } from "@/lib/shop-categories";
import { useHydrated } from "@/lib/use-hydrated";
import { findJoinPostcodeAction, submitApplicationAction } from "./actions";
import { PlanCards } from "./PlanCards";

const CATEGORY_OPTIONS = Object.entries(SHOP_CATEGORIES).map(([value, label]) => ({
  value,
  label,
}));

type TextFieldName = Exclude<ApplicationField, "pin" | "plan" | "termsAccepted">;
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
 * submit (or a retried request) can only ever add one application.
 */
export function JoinForm(): React.JSX.Element {
  const ids = {
    form: useId(),
    error: useId(),
    plan: useId(),
    preparing: useId(),
  };
  const hydrated = useHydrated();
  const [submissionId] = useState(() => crypto.randomUUID());
  const [terms, setTerms] = useState(false);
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
  const centre = pin ?? found;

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
        pin,
        termsAccepted: terms,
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

  if (result) {
    return (
      <div
        id="join-result"
        // Focused as it mounts (after the commit), so screen readers and keyboards land on the answer.
        ref={(el) => {
          el?.focus();
        }}
        tabIndex={-1}
        role="status"
        className="flex flex-col items-start gap-3 outline-none"
        data-testid={`join-${result.status === "received" ? "received" : "already"}`}
      >
        <Icon icon={CheckCircle2} size={32} className="text-success" />
        {result.status === "received" ? (
          <>
            <h2 className="text-h2">Application received</h2>
            <p className="text-body">
              Thanks! We&apos;ve emailed a confirmation to{" "}
              <span className="font-semibold break-all">{result.email}</span>. We&apos;ll review
              your application and email you as soon as we&apos;ve decided.
            </p>
          </>
        ) : (
          <>
            <h2 className="text-h2">We already have your application</h2>
            <p className="text-body">
              We received an application from{" "}
              <span className="font-semibold break-all">{result.email}</span> in the last 24 hours,
              so there&apos;s no need to send another. We&apos;ll email you as soon as we&apos;ve
              reviewed it. If something needs changing, just reply to our confirmation email.
            </p>
          </>
        )}
      </div>
    );
  }

  const field = (name: TextFieldName) => ({
    name,
    onChange: clear(name),
    error: errors[name],
    errorKey: attempt,
  });

  return (
    <form
      ref={formRef}
      id={ids.form}
      noValidate
      onSubmit={(e) => void submit(e)}
      aria-describedby={formError ? ids.error : undefined}
      className="flex flex-col gap-5"
      data-testid="join-form"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div data-field="businessName">
          <TextField
            label="Business name *"
            autoComplete="organization"
            maxLength={APPLICATION_LIMITS.businessName}
            {...field("businessName")}
            data-testid="join-business-name"
          />
        </div>
        <div data-field="tradingName">
          <TextField
            label="Trading name"
            hint="Optional. If customers know you by another name."
            maxLength={APPLICATION_LIMITS.tradingName}
            {...field("tradingName")}
            data-testid="join-trading-name"
          />
        </div>
        <div data-field="category">
          <Select
            label="Category *"
            placeholder="Choose a category"
            options={CATEGORY_OPTIONS}
            name="category"
            defaultValue=""
            onChange={clear("category")}
            error={errors.category}
            errorKey={attempt}
            data-testid="join-category"
          />
        </div>
        <div data-field="ownerName">
          <TextField
            label="Owner name *"
            hint="Or the main contact for the shop."
            autoComplete="name"
            maxLength={APPLICATION_LIMITS.ownerName}
            {...field("ownerName")}
            data-testid="join-owner-name"
          />
        </div>
        <div data-field="email">
          <TextField
            label="Email *"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={APPLICATION_LIMITS.email}
            {...field("email")}
            data-testid="join-email"
          />
        </div>
        <div data-field="phone">
          <TextField
            label="Phone *"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={APPLICATION_LIMITS.phone}
            {...field("phone")}
            data-testid="join-phone"
          />
        </div>
      </div>

      <fieldset className="flex flex-col gap-4">
        <legend className="text-h3 mb-3">Business address</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div data-field="addressLine1">
            <TextField
              label="Address line 1 *"
              autoComplete="address-line1"
              maxLength={APPLICATION_LIMITS.addressLine}
              {...field("addressLine1")}
              data-testid="join-address-1"
            />
          </div>
          <div data-field="addressLine2">
            <TextField
              label="Address line 2"
              hint="Optional."
              autoComplete="address-line2"
              maxLength={APPLICATION_LIMITS.addressLine}
              {...field("addressLine2")}
              data-testid="join-address-2"
            />
          </div>
          <div data-field="town">
            <TextField
              label="Town or city *"
              autoComplete="address-level2"
              maxLength={APPLICATION_LIMITS.town}
              {...field("town")}
              data-testid="join-town"
            />
          </div>
          <div className="flex items-start gap-3" data-field="postcode">
            <TextField
              className="min-w-0 flex-1"
              label="Postcode *"
              autoComplete="postal-code"
              autoCapitalize="characters"
              enterKeyHint="search"
              maxLength={APPLICATION_LIMITS.postcode}
              {...field("postcode")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void find();
                }
              }}
              data-testid="join-postcode"
            />
            <Button
              className="mt-1.5"
              variant="orbit"
              size={46}
              celebrate={false}
              loading={finding}
              disabled={!hydrated}
              icon={<Icon icon={Search} size={16} />}
              onClick={find}
              aria-label="Find postcode"
              data-testid="join-postcode-find"
            >
              {/* Icon only on the narrowest phones, so the postcode label keeps its room. */}
              <span className="max-[380px]:sr-only">Find</span>
            </Button>
          </div>
        </div>
        {postcodeNote ? (
          <p role="status" className="text-small text-ink-2" data-testid="join-postcode-note">
            {postcodeNote}
          </p>
        ) : null}
        {centre ? (
          <div className="flex flex-col gap-2" data-field="pin">
            <PinMap
              centre={centre}
              label="Your shop's location"
              onMove={(c) => {
                setPin(c);
                if (errors.pin) setErrors(({ pin: _p, ...rest }) => rest);
              }}
              testId="join-pin-map"
            />
          </div>
        ) : (
          <p className="text-small text-ink-2" data-testid="join-pin-empty">
            Find your postcode to place your shop on the map (optional).
          </p>
        )}
        {errors.pin ? (
          <p role="alert" className="text-small text-danger" data-testid="join-pin-error">
            {errors.pin}
          </p>
        ) : null}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div data-field="googleBusinessLink">
          <TextField
            label="Google Business link"
            hint="Optional. Your Google Maps or Business profile link."
            type="url"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={APPLICATION_LIMITS.googleBusinessLink}
            {...field("googleBusinessLink")}
            data-testid="join-google-link"
          />
        </div>
        <div data-field="companiesHouseNumber">
          <TextField
            label="Company number"
            hint="Optional. Companies House, 8 characters, like 01234567."
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={APPLICATION_LIMITS.companiesHouseNumber}
            {...field("companiesHouseNumber")}
            data-testid="join-companies-house"
          />
        </div>
      </div>

      <div data-field="plan">
        <PlanCards error={errors.plan} errorId={ids.plan} />
      </div>

      <div className="flex flex-col gap-2" data-field="termsAccepted">
        <Checkbox
          label="I agree to the Moz Rewards Shop Terms and Privacy Policy. *"
          checked={terms}
          onCheckedChange={(v) => {
            setTerms(v);
            if (errors.termsAccepted) setErrors(({ termsAccepted: _t, ...rest }) => rest);
          }}
          error={errors.termsAccepted}
          data-testid="join-terms"
        />
        <p className="text-small text-ink-2 pl-10">
          Read the{" "}
          <a
            href="/terms/shop"
            target="_blank"
            rel="noopener"
            className="underline underline-offset-2"
          >
            Shop Terms
          </a>{" "}
          and the{" "}
          <a
            href="/privacy"
            target="_blank"
            rel="noopener"
            className="underline underline-offset-2"
          >
            Privacy Policy
          </a>{" "}
          (open in a new tab).
        </p>
      </div>

      <Turnstile key={round} action="shop-application" onToken={onToken} />

      {formError ? (
        <p id={ids.error} role="alert" className="text-danger text-small" data-testid="join-error">
          {formError}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        <Button
          type="submit"
          block
          loading={busy || waiting}
          disabled={!hydrated}
          aria-describedby={hydrated ? undefined : ids.preparing}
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
  );
}
