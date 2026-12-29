"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { withNetworkGuard } from "@/features/auth/network";
import { BIRTHDAY_INVALID, cleanPersonName, validBirthday } from "@/features/join/profile-input";
import {
  PROFILE_FIELD_IDS,
  PROFILE_FIELD_ORDER,
  type ProfileDraft,
  type ProfileErrors,
  type ProfileField,
  ProfileFields,
} from "@/features/join/ProfileFields";
import { AGE_MESSAGES } from "@/lib/age";
import { mobileFieldCopy } from "@/lib/mobile-copy";
import { useHydrated } from "@/lib/use-hydrated";
import { updateMyProfileAction } from "./actions";

/**
 * Me → Edit profile (P5-01 plan §4 [6]; PRODUCT §17): name, mobile and birthday with the join flow's fields and
 * rules (the server checks again and is the control). A phone change wants a sign-in in the last 15 minutes: the
 * server answers REAUTH_REQUIRED and the page's fresh sign-in panel shows (`onReauth`); the other changes save.
 */
export function ProfileForm({
  initial,
  phoneHome = null,
  onReauth,
}: {
  initial: Omit<ProfileDraft, "over13">;
  /** DI-02: the country a number without a code is read as ("the UK"); null = UK numbers only. */
  phoneHome?: string | null;
  onReauth?: (() => void) | undefined;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const inFlight = useRef(false);
  const [draft, setDraft] = useState<ProfileDraft>({ ...initial, over13: true });
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  function check(): ProfileErrors {
    const out: ProfileErrors = {};
    const name = cleanPersonName(draft.fullName);
    if (!name.ok) out.fullName = name.message;
    if (!draft.phone.trim()) out.phone = mobileFieldCopy(phoneHome).empty;
    if (draft.day || draft.month) {
      if (!draft.day || !draft.month || !validBirthday(Number(draft.day), Number(draft.month)))
        out.birthday = BIRTHDAY_INVALID;
    }
    return out;
  }

  function showErrors(next: ProfileErrors): boolean {
    setErrors(next);
    const first = PROFILE_FIELD_ORDER.find((f) => next[f]);
    if (!first) return false;
    document.getElementById(PROFILE_FIELD_IDS[first])?.focus();
    return true;
  }

  async function submit(): Promise<void> {
    if (inFlight.current) return;
    setStatus(null);
    if (showErrors(check())) return;
    inFlight.current = true;
    setPending(true);
    const res = await withNetworkGuard(() =>
      updateMyProfileAction({
        fullName: draft.fullName,
        phone: draft.phone,
        birthdayDay: draft.day ? Number(draft.day) : null,
        birthdayMonth: draft.month ? Number(draft.month) : null,
      }),
    );
    inFlight.current = false;
    setPending(false);
    if (!res.ok) {
      setStatus({ tone: "error", text: res.message });
      return;
    }
    if (!res.value.ok) {
      const { error } = res.value;
      if (error.code === "REAUTH_REQUIRED") onReauth?.();
      const fromServer: ProfileErrors = {};
      for (const [key, messages] of Object.entries(error.fieldErrors ?? {})) {
        if (key in PROFILE_FIELD_IDS && messages[0]) fromServer[key as ProfileField] = messages[0];
      }
      if (!showErrors(fromServer)) setStatus({ tone: "error", text: error.message });
      return;
    }
    setStatus({
      tone: "ok",
      text: res.value.data.status === "unchanged" ? "Nothing to change." : "Your profile is saved.",
    });
    router.refresh();
  }

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid="profile-form"
    >
      <ProfileFields
        value={draft}
        onChange={(patch) => {
          setDraft((d) => ({ ...d, ...patch }));
        }}
        errors={errors}
        askOver13={false}
        phoneHome={phoneHome}
        phoneNote={
          errors.phone === AGE_MESSAGES.numberNeedsAdult ? (
            <TransitionLink
              href="/me"
              direction="back"
              className="hit-44 text-small self-start font-semibold underline underline-offset-2"
              data-testid="profile-age-link"
            >
              Confirm you&apos;re 18 or over
            </TransitionLink>
          ) : null
        }
      />
      <div>
        <Button type="submit" loading={pending} disabled={!hydrated} data-testid="profile-save">
          Save changes
        </Button>
      </div>
      <p
        role="status"
        aria-live="polite"
        className={status?.tone === "error" ? "text-danger text-body" : "text-ink-2 text-body"}
        data-testid="profile-status"
      >
        {status?.text ?? ""}
      </p>
    </form>
  );
}

/** The page's client part: the form, and the fresh sign-in panel once a phone change asks for it. */
export function ProfileEdit({
  initial,
  phoneHome,
  signInAgain,
}: {
  initial: Omit<ProfileDraft, "over13">;
  phoneHome: string | null;
  signInAgain: React.ReactNode;
}): React.JSX.Element {
  const [reauth, setReauth] = useState(false);
  return (
    <>
      <Card className="flex flex-col gap-5 p-5 sm:p-6">
        <ProfileForm
          initial={initial}
          phoneHome={phoneHome}
          onReauth={() => {
            setReauth(true);
          }}
        />
      </Card>
      {reauth ? signInAgain : null}
    </>
  );
}
