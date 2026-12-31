"use client";

import { useRouter } from "next/navigation";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { leaveSheets } from "@/components/ui/sheet-history";
import { BirthFields, bornOf, EMPTY_BIRTH } from "@/features/age/BirthFields";
import { withNetworkGuard } from "@/features/auth/network";
import { AGE_MESSAGES, ageDoubleCheck, type YearMonth } from "@/lib/age";
import type { JoinAsks } from "@/lib/join-asks";
import { mobileFieldCopy } from "@/lib/mobile-copy";
import { landingJoinPath } from "@/lib/referral-invite";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { joinShopAction } from "./actions";
import { JoinAgeRefused, JoinTerms } from "./JoinTerms";
import {
  BIRTHDAY_INVALID,
  cleanPersonName,
  OVER_13_REQUIRED,
  TERMS_REQUIRED,
  validBirthday,
} from "./profile-input";
import {
  EMPTY_PROFILE,
  PROFILE_FIELD_IDS,
  PROFILE_FIELD_ORDER,
  type ProfileDraft,
  type ProfileErrors,
  ProfileFields,
} from "./ProfileFields";

/** Longer names make the footer button "Join" so it stays one line at 320 (P1-A QA minor 5). */
const BUTTON_NAME_MAX = 24;
/** The second tap of a double tap on Join must not answer the age double-check that has just appeared (IC-4). */
const CHECK_GUARD_MS = 400;

/** The sheet's own questions beside the profile's (IC-4), after them in form order. */
type JoinErrors = ProfileErrors & { born?: string; terms?: string };
const FIELD_IDS = { ...PROFILE_FIELD_IDS, born: "join-born-month", terms: "join-terms" } as const;
const FIELD_ORDER = [...PROFILE_FIELD_ORDER, "born", "terms"] as const;
const BORN_YEAR_ID = "join-born-year";
const BORN_ERROR_ID = "join-born-error";
const CLOSE_ID = "join-close";

/**
 * The join sheet for a signed-in visitor who isn't a member (PRODUCT §3, P1-04, C-52): BottomSheet on phones,
 * Modal from 1024px. Loaded on demand by `JoinCta` (C-64), which owns the CTA and whether the sheet is open. First join asks for the profile (name, mobile, optional
 * birthday, 13+); every join asks the shop's marketing question, unticked. The consent text and version come
 * from the server render, so a wording change reaches the sheet with `router.refresh()` (security design L11).
 * What was typed survives closing and reopening the sheet (it stays mounted once loaded); nothing is stored until the join succeeds. A form-level error
 * shows in the footer, by the button, so it is on screen however far the form is scrolled (P1-A DES-M1).
 *
 * IC-4: `asks` says what else is asked. The terms box, unticked, until the current wording is agreed. The birth month
 * and year instead of the 13+ box where 18+ is needed: at a shop abroad, or once the server has read a number from
 * outside the UK; one neutral double-check above the button before it is sent. A refusal takes the form's place.
 */
export function JoinSheet({
  shopCode,
  shopName,
  asks,
  today,
  phoneHome = null,
  consent,
  referralCode = null,
  open,
  onOpenChange,
}: {
  shopCode: string;
  /** P3-11: the invite code the landing page carried (`?ref=`), sent with the join; null without one. */
  referralCode?: string | null;
  shopName: string;
  /** IC-4: what the server asks this customer at this shop (`joinAsks`); it checks all of it again. */
  asks: JoinAsks;
  /** This month in London, for the birth year's choices. */
  today: YearMonth;
  /** DI-02: the country a number without a code is read as ("Saudi Arabia"); null = UK numbers only. */
  phoneHome?: string | null;
  /** The question as rendered; `shopName` is sent back so the server can tell the customer saw today's text. */
  consent: { version: string; question: string; details: string; shopName: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [profile, setProfile] = useState<ProfileDraft>(EMPTY_PROFILE);
  const [optIn, setOptIn] = useState(false);
  const [terms, setTerms] = useState(false);
  const [birth, setBirth] = useState(EMPTY_BIRTH);
  /** The server read a number from outside the UK: 18+ is asked at a UK shop too. */
  const [foreignNumber, setForeignNumber] = useState(false);
  /** The birth month and year wait for "is that right?"; `settling` while a double tap could still answer it. */
  const [checking, setChecking] = useState(false);
  const [settling, setSettling] = useState(false);
  const [ageRefusal, setAgeRefusal] = useState<string | null>(null);
  const [errors, setErrors] = useState<JoinErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  /** The shop refused the join (not taking members): the button can only close the sheet. */
  const [refused, setRefused] = useState(false);
  const [pending, setPending] = useState(false);
  // State lags a second tap in the same task (double tap, Enter + click): the ref doesn't (P1-A QA minor 4).
  const inFlight = useRef(false);

  const { needsProfile, termsVersion } = asks;
  const askBorn = asks.age === "adult" || foreignNumber;
  const born = askBorn ? bornOf(birth) : null;
  const refusal = ageRefusal ?? (asks.age === "locked" ? asks.refusal : null);
  const closed = refused || refusal !== null;

  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => {
      setSettling(false);
    }, CHECK_GUARD_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [settling]);

  // A final refusal locks or removes the field that had the focus: the one button left takes it (W6).
  useEffect(() => {
    if (refused || ageRefusal !== null) document.getElementById(CLOSE_ID)?.focus();
  }, [refused, ageRefusal]);

  function check(): JoinErrors {
    const out: JoinErrors = needsProfile ? checkProfile() : {};
    if (askBorn && !born) out.born = AGE_MESSAGES.invalid;
    if (termsVersion !== null && !terms) out.terms = TERMS_REQUIRED;
    return out;
  }

  function checkProfile(): ProfileErrors {
    const out: ProfileErrors = {};
    const name = cleanPersonName(profile.fullName);
    if (!name.ok) out.fullName = name.message;
    if (!profile.phone.trim()) out.phone = mobileFieldCopy(phoneHome).empty;
    if (profile.day || profile.month) {
      if (
        !profile.day ||
        !profile.month ||
        !validBirthday(Number(profile.day), Number(profile.month))
      )
        out.birthday = BIRTHDAY_INVALID;
    }
    if (!askBorn && !profile.over13) out.over13 = OVER_13_REQUIRED;
    return out;
  }

  function showErrors(next: JoinErrors): boolean {
    setErrors(next);
    const first = FIELD_ORDER.find((f) => next[f]);
    if (!first) return false;
    const id = first === "born" && birth.month && !birth.year ? BORN_YEAR_ID : FIELD_IDS[first];
    document.getElementById(id)?.focus();
    return true;
  }

  function done(): void {
    inFlight.current = false;
    setPending(false);
  }

  async function submit(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current || closed || settling) return;
    setFormError(null);
    if (showErrors(check())) {
      setChecking(false);
      return;
    }
    if (born && !checking) {
      setChecking(true);
      setSettling(true);
      return;
    }
    inFlight.current = true;
    setPending(true);
    const res = await withNetworkGuard(() =>
      joinShopAction({
        shopCode,
        marketingOptIn: optIn,
        consentVersion: consent.version,
        consentShopName: consent.shopName,
        termsVersion: terms ? termsVersion : null,
        born,
        ...(referralCode ? { referralCode } : {}),
        profile: needsProfile
          ? {
              fullName: profile.fullName,
              phone: profile.phone,
              birthdayDay: profile.day ? Number(profile.day) : null,
              birthdayMonth: profile.month ? Number(profile.month) : null,
              // A tick given before the birth question took the box's place still counts for a UK number.
              ...(profile.over13 ? { over13: true as const } : {}),
            }
          : null,
      }),
    );
    if (!res.ok) {
      setFormError(res.message);
      done();
      return;
    }
    if (!res.value.ok) {
      const { error } = res.value;
      setChecking(false);
      if (error.code === "UNAUTHENTICATED") {
        // The session ended while the sheet was open: sign in again and come back to it (P1-A QA minor 3).
        await leaveSheets();
        router.push(
          `/sign-in?returnTo=${encodeURIComponent(landingJoinPath(shopCode, referralCode))}`,
        );
        return;
      }
      const fromServer: JoinErrors = {};
      for (const [key, messages] of Object.entries(error.fieldErrors ?? {})) {
        const field = key.replace(/^profile\./, "") as keyof typeof FIELD_IDS;
        if (field in FIELD_IDS && messages[0]) fromServer[field] = messages[0];
      }
      if (error.code === "FORBIDDEN" && fromServer.born) {
        setAgeRefusal(fromServer.born);
        done();
        return;
      }
      // The birth fields must be on screen before they can take the focus.
      if (fromServer.born)
        flushSync(() => {
          setForeignNumber(true);
        });
      if (!showErrors(fromServer)) setFormError(error.message);
      if (error.code === "FORBIDDEN") setRefused(true);
      if (error.code === "CONFLICT") {
        // The consent or terms wording changed: fetch the new text and ask again, unticked.
        setOptIn(false);
        setTerms(false);
        router.refresh();
      }
      done();
      return;
    }
    const { shopId, firstJoin } = res.value.data;
    // The sheet's own history entry goes first: Back from the shop page lands on the landing, not an empty sheet entry.
    await leaveSheets();
    router.push(`/shops/${shopId}${firstJoin ? "?welcome=1" : ""}`);
  }

  const close = (): void => {
    if (!pending) onOpenChange(false);
  };
  const Overlay = desktop ? Modal : BottomSheet;
  return (
    <>
      <Overlay
        open={open}
        onClose={close}
        historyBack
        title={`Join ${shopName}`}
        description={
          refusal !== null
            ? undefined
            : needsProfile
              ? "A few details first. You only do this once."
              : termsVersion !== null || askBorn
                ? "A quick check, then you can start collecting."
                : "One question, then you can start collecting."
        }
        footer={
          <div className="flex w-full flex-col gap-3">
            {formError ? (
              <p role="alert" className="text-small text-danger" data-testid="join-error">
                {formError}
              </p>
            ) : null}
            <div role="status" className="empty:hidden">
              {checking && born ? (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-body font-semibold" data-testid="age-double-check">
                    {ageDoubleCheck(born)}
                  </p>
                  <Button
                    variant="ghost"
                    size={46}
                    celebrate={false}
                    disabled={pending}
                    onClick={() => {
                      setChecking(false);
                      document.getElementById(FIELD_IDS.born)?.focus();
                    }}
                    data-testid="age-change"
                  >
                    Change
                  </Button>
                </div>
              ) : null}
            </div>
            {closed ? (
              <Button
                id={CLOSE_ID}
                size={54}
                block
                variant="orbit"
                onClick={close}
                data-testid="join-submit"
              >
                Close
              </Button>
            ) : (
              <Button
                type="submit"
                form="join-form"
                size={54}
                block
                loading={pending}
                aria-disabled={settling || undefined}
                celebrate={!askBorn}
                data-testid="join-submit"
              >
                {checking
                  ? "Yes, that's right"
                  : shopName.length > BUTTON_NAME_MAX
                    ? "Join"
                    : `Join ${shopName}`}
              </Button>
            )}
          </div>
        }
      >
        {refusal !== null ? (
          <JoinAgeRefused words={refusal} newAccount={needsProfile} />
        ) : (
          <form id="join-form" noValidate onSubmit={(e) => void submit(e)} data-testid="join-form">
            {/* After a final refusal there is nothing left to send: what was typed stays, locked. */}
            <fieldset
              disabled={refused}
              data-locked={refused ? "" : undefined}
              className="flex min-w-0 flex-col gap-4"
            >
              {needsProfile ? (
                <ProfileFields
                  value={profile}
                  onChange={(patch) => {
                    setProfile((p) => ({ ...p, ...patch }));
                  }}
                  errors={errors}
                  askOver13={!askBorn}
                  phoneHome={phoneHome}
                />
              ) : null}
              {askBorn ? (
                <div className="flex flex-col gap-3">
                  <BirthFields
                    today={today}
                    value={birth}
                    onChange={(next) => {
                      setBirth(next);
                      setChecking(false);
                      setErrors(({ born: _born, ...rest }) => rest);
                    }}
                    error={errors.born !== undefined}
                    errorId={BORN_ERROR_ID}
                    monthId={FIELD_IDS.born}
                    yearId={BORN_YEAR_ID}
                  />
                  {errors.born ? (
                    <p
                      id={BORN_ERROR_ID}
                      className="text-small text-danger"
                      data-testid="age-error"
                    >
                      {errors.born}
                    </p>
                  ) : null}
                  <div className="text-small text-ink-2 flex flex-col gap-1" data-testid="age-kept">
                    <p>We ask this for shops and mobile numbers outside the UK.</p>
                    <p>{AGE_MESSAGES.kept}</p>
                    <p>
                      {needsProfile ? AGE_MESSAGES.keptNothingUnder18 : AGE_MESSAGES.keptUnder18}
                    </p>
                  </div>
                </div>
              ) : null}
              {termsVersion !== null ? (
                <JoinTerms
                  id={FIELD_IDS.terms}
                  checked={terms}
                  onCheckedChange={(on) => {
                    setTerms(on);
                    if (on) setErrors(({ terms: _terms, ...rest }) => rest);
                  }}
                  error={errors.terms}
                />
              ) : null}
              <Checkbox
                label={consent.question}
                description={consent.details}
                checked={optIn}
                onCheckedChange={setOptIn}
                data-testid="join-marketing"
              />
            </fieldset>
          </form>
        )}
      </Overlay>
    </>
  );
}
