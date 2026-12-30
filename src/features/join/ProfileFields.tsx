"use client";

import { Checkbox } from "@/components/ui/Checkbox";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { mobileFieldCopy } from "@/lib/mobile-copy";
import { useHydrated } from "@/lib/use-hydrated";
import { NAME_MAX } from "./profile-input";
import type { KeyboardEvent } from "react";

export type ProfileField = "fullName" | "phone" | "birthday" | "over13";
export type ProfileErrors = Partial<Record<ProfileField, string>>;
export type ProfileDraft = {
  fullName: string;
  phone: string;
  day: string;
  month: string;
  over13: boolean;
};

export const EMPTY_PROFILE: ProfileDraft = {
  fullName: "",
  phone: "",
  day: "",
  month: "",
  over13: false,
};

/** The element each error focuses, in form order (the first error gets focus). */
export const PROFILE_FIELD_IDS: Record<ProfileField, string> = {
  fullName: "join-name",
  phone: "join-phone",
  birthday: "join-birthday-day",
  over13: "join-over13",
};
export const PROFILE_FIELD_ORDER: readonly ProfileField[] = [
  "fullName",
  "phone",
  "birthday",
  "over13",
];

/**
 * Enter does what the keyboard's "Next" key says: the next field, not the form (W6). Not while an input method is
 * composing: that Enter picks the word.
 */
const nextOnEnter =
  (next: ProfileField) =>
  (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    document.getElementById(PROFILE_FIELD_IDS[next])?.focus();
  };

/** An empty Day or Month: the label above already names it, and "Choose" doesn't fit the day column at 320. */
const UNSET = "–";

const DAYS = Array.from({ length: 31 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}));
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
].map((label, i) => ({ value: String(i + 1), label }));

/**
 * The first-join profile (P1-04): full name, mobile, optional birthday (day and month, never the year) and
 * the 13+ confirmation (not on Me → Edit profile, P5-01). Controlled by the join sheet, which validates and sends it.
 * On a page rendered by the server (Edit profile) the text fields wait for hydration like the selects, so nothing
 * typed early is lost (KI-20).
 */
export function ProfileFields({
  value,
  onChange,
  errors,
  askOver13 = true,
  phoneHome = null,
  phoneNote = null,
}: {
  value: ProfileDraft;
  onChange: (patch: Partial<ProfileDraft>) => void;
  errors: ProfileErrors;
  /** Off on Me → Edit profile (P5-01), and at a join that asks the birth month and year instead (IC-4). */
  askOver13?: boolean;
  /** DI-02: the country a number without a code is read as ("Saudi Arabia"); null = UK numbers only. */
  phoneHome?: string | null;
  /** IC-4: right under the mobile field, e.g. the way to the age check its message asks for. */
  phoneNote?: React.ReactNode;
}): React.JSX.Element {
  const birthdayDescribedBy = errors.birthday ? "join-birthday-error" : "join-birthday-hint";
  const mobile = mobileFieldCopy(phoneHome);
  const hydrated = useHydrated();
  return (
    <>
      <TextField
        id={PROFILE_FIELD_IDS.fullName}
        label="Full name"
        autoComplete="name"
        autoCapitalize="words"
        enterKeyHint="next"
        onKeyDown={nextOnEnter("phone")}
        maxLength={NAME_MAX}
        value={value.fullName}
        disabled={!hydrated}
        onChange={(e) => {
          onChange({ fullName: e.target.value });
        }}
        error={errors.fullName}
        required
      />
      <TextField
        id={PROFILE_FIELD_IDS.phone}
        label={mobile.label}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        enterKeyHint="next"
        onKeyDown={nextOnEnter("birthday")}
        maxLength={20}
        value={value.phone}
        disabled={!hydrated}
        onChange={(e) => {
          onChange({ phone: e.target.value });
        }}
        hint={`${mobile.codeHint ? `${mobile.codeHint} ` : ""}Shops you join see it partly hidden. We don't send you texts.`}
        error={errors.phone}
        required
      />
      {phoneNote}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-small text-ink mb-2 font-semibold">Birthday (optional)</legend>
        {/* P1-A QA minor 6: the day column keeps room for its value next to the select's chevron at 320. */}
        <div className="grid grid-cols-[minmax(6.5rem,1fr)_2fr] gap-3">
          <Select
            id={PROFILE_FIELD_IDS.birthday}
            label="Day"
            options={DAYS}
            placeholder={UNSET}
            value={value.day}
            onChange={(e) => {
              onChange({ day: e.target.value });
            }}
            aria-invalid={errors.birthday ? true : undefined}
            aria-describedby={birthdayDescribedBy}
          />
          <Select
            label="Month"
            options={MONTHS}
            placeholder={UNSET}
            value={value.month}
            onChange={(e) => {
              onChange({ month: e.target.value });
            }}
            aria-invalid={errors.birthday ? true : undefined}
            aria-describedby={birthdayDescribedBy}
          />
        </div>
        {errors.birthday ? (
          <p id="join-birthday-error" className="text-small text-danger">
            {errors.birthday}
          </p>
        ) : null}
        <p id="join-birthday-hint" className="text-small text-ink-2">
          If you say yes to a shop&rsquo;s offers, it may send you a birthday treat. We never ask
          for the year here.
        </p>
      </fieldset>
      {askOver13 ? (
        <Checkbox
          id={PROFILE_FIELD_IDS.over13}
          label="I am 13 or over"
          checked={value.over13}
          onCheckedChange={(over13) => {
            onChange({ over13 });
          }}
          error={errors.over13}
          data-testid="join-over13"
        />
      ) : null}
    </>
  );
}
