"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { TextArea, TextField } from "@/components/ui/TextField";
import { PROFILE_LIMITS, SHOP_CATEGORIES } from "@/lib/shop-settings";
import { useHydrated } from "@/lib/use-hydrated";
import { saveProfileAction } from "./actions";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

export type ProfileView = {
  name: string;
  tradingName: string;
  category: string;
  description: string;
  phone: string;
};

const CATEGORY_OPTIONS = Object.entries(SHOP_CATEGORIES).map(([value, label]) => ({
  value,
  label,
}));

/** Name, trading name, category, description and phone (PRODUCT §14): what customers see on the shop's page. */
export function ProfileCard({
  shopId,
  initial,
}: {
  shopId: string;
  initial: ProfileView;
}): React.JSX.Element {
  const [form, setForm] = useState(initial);
  // What the stored profile was when this form loaded (then each save's answer): a save from a stale tab is refused
  // instead of undoing a change saved elsewhere (P4-10, FOLLOWUPS L130).
  const [base, setBase] = useState(initial);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  // KI-137: the fields are React state; text typed before hydration was wiped and the save sent the old value
  // (CI 49054877373, WebKit + iPhone 14).
  const hydrated = useHydrated();
  const saveProfile = async (): Promise<false | undefined> => {
    const res = await save(
      () => saveProfileAction({ shopId, ...form, expected: base }),
      "Profile saved.",
    );
    if (res === false) return false;
    setBase(res.profile);
    setForm(res.profile);
    return undefined;
  };
  // An older or admin-set key not in the list stays selectable, so saving other fields never changes it.
  const options =
    form.category in SHOP_CATEGORIES || form.category === ""
      ? CATEGORY_OPTIONS
      : [...CATEGORY_OPTIONS, { value: form.category, label: form.category }];

  const field = <K extends keyof ProfileView>(key: K) => ({
    value: form[key],
    error: errors[key],
    errorKey: attempt,
    onChange: (
      e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
    ) => {
      setForm((f) => ({ ...f, [key]: e.target.value }));
      clearError(key);
    },
  });

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Profile"
      description="How your shop appears to customers."
      testId="settings-profile"
      footer={
        <Button
          size={46}
          loading={busy}
          disabled={!hydrated}
          resultLabel="Saved"
          onClick={saveProfile}
          data-testid="settings-profile-save"
        >
          Save profile
        </Button>
      }
    >
      <fieldset
        disabled={!hydrated}
        data-hydrating={hydrated ? undefined : ""}
        data-profile-form
        className="contents"
      >
        {/* One column again from 1024 px, where the card is half the page: side by side cut "Brew & Bloc" and phones. */}
        <div className="grid gap-4 sm:grid-cols-2 lg:max-2xl:grid-cols-1">
          <TextField
            label="Shop name"
            maxLength={PROFILE_LIMITS.name}
            autoComplete="organization"
            required
            {...field("name")}
          />
          <TextField
            label="Trading name"
            hint="Optional. Shown if it's different from your shop name."
            maxLength={PROFILE_LIMITS.tradingName}
            {...field("tradingName")}
          />
          <Select label="Category" options={options} {...field("category")} />
          <TextField
            label="Phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            hint="Shown on your shop page."
            {...field("phone")}
          />
        </div>
        <TextArea
          label="Description"
          hint={`${String(form.description.length)} of ${String(PROFILE_LIMITS.description)} characters.`}
          maxLength={PROFILE_LIMITS.description}
          rows={4}
          {...field("description")}
        />
      </fieldset>
    </SettingsCard>
  );
}
