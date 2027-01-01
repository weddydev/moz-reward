"use client";

import { Search } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { PinMap } from "@/features/settings/PinMap";
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import { PRIVACY_PATH, SHOP_TERMS_PATH } from "@/lib/legal-paths";
import { APPLICATION_LIMITS, type ApplicationField } from "@/lib/registration-fields";
import { SHOP_CATEGORIES } from "@/lib/shop-categories";

const CATEGORY_OPTIONS = Object.entries(SHOP_CATEGORIES).map(([value, label]) => ({
  value,
  label,
}));

/** The `/join` fields read from the form on submit (uncontrolled, so hydration keeps what was typed). */
export type TextFieldName = Exclude<ApplicationField, "pin" | "plan" | "termsAccepted">;

/** A field's name, its message and the handler that clears it as the applicant types. */
export type FieldBinding = (name: TextFieldName) => {
  name: TextFieldName;
  onChange: () => void;
  error: string | undefined;
  errorKey: number;
};

/**
 * The `/join` form's field groups (P2-08, DESIGN §15 screen 14). Each field sits in a `data-field` wrapper, so the
 * form can focus the first one to fix. The form owns every value and message; these only lay the fields out.
 */
export function BusinessFields({
  field,
  country = "GB",
}: {
  field: FieldBinding;
  /** DI-01: outside the UK the phone hint shows the country's own format. */
  country?: CountryCode;
}): React.JSX.Element {
  return (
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
          defaultValue=""
          {...field("category")}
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
          {...(country === "GB" ? {} : { hint: `Like ${COUNTRIES[country].phoneExample}.` })}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={APPLICATION_LIMITS.phone}
          {...field("phone")}
          data-testid="join-phone"
        />
      </div>
    </div>
  );
}

/** The address, the postcode lookup and the optional map pin. */
/** DI-01: the shop's country, shown only while more than one is offered; the UK first. */
export function CountryField({
  countries,
  country,
  onCountry,
  error,
  errorKey,
}: {
  countries: readonly CountryCode[];
  country: CountryCode;
  onCountry: (code: CountryCode) => void;
  error: string | undefined;
  errorKey: number;
}): React.JSX.Element {
  return (
    <div data-field="country">
      <Select
        label="Country *"
        name="country"
        options={countries.map((code) => ({ value: code, label: COUNTRIES[code].name }))}
        value={country}
        onChange={(e) => {
          const next = countries.find((c) => c === e.currentTarget.value);
          if (next) onCountry(next);
        }}
        error={error}
        errorKey={errorKey}
        data-testid="join-country"
      />
    </div>
  );
}

export function AddressFields({
  field,
  country = "GB",
  countryField,
  hydrated,
  finding,
  onFind,
  postcodeNote,
  centre,
  onPinMove,
  pinError,
}: {
  field: FieldBinding;
  /** DI-01: outside the UK the postal code is optional, there is no lookup, and the map opens on the country. */
  country?: CountryCode;
  countryField?: React.ReactNode;
  hydrated: boolean;
  finding: boolean;
  onFind: () => void;
  postcodeNote: string | null;
  centre: LngLat | null;
  onPinMove: (c: LngLat) => void;
  pinError: string | undefined;
}): React.JSX.Element {
  const pinErrorId = useId();
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="text-h3 mb-3">Business address</legend>
      {countryField}
      <div className="grid gap-4 sm:grid-cols-2">
        {/* As in Settings > Location: line 1 and the postcode row are full width, so a postcode isn't cut (P5-14). */}
        <div data-field="addressLine1" className="sm:col-span-2">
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
        {country === "GB" ? (
          <div className="flex items-start gap-3 sm:col-span-2" data-field="postcode">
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
                  onFind();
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
              onClick={onFind}
              aria-label="Find postcode"
              data-testid="join-postcode-find"
            >
              {/* Icon only on the narrowest phones, so the postcode label keeps its room. */}
              <span className="max-[380px]:sr-only">Find</span>
            </Button>
          </div>
        ) : (
          <div data-field="postcode">
            <TextField
              label={COUNTRIES[country].postal.label}
              hint={`Optional. Like ${COUNTRIES[country].postal.example}.`}
              autoComplete="postal-code"
              inputMode="numeric"
              maxLength={APPLICATION_LIMITS.postcode}
              {...field("postcode")}
              data-testid="join-postcode"
            />
          </div>
        )}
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
            label={country === "GB" ? "Your shop's location" : "Your shop's location *"}
            onMove={onPinMove}
            testId="join-pin-map"
            errorId={pinError ? pinErrorId : undefined}
          />
        </div>
      ) : (
        <p className="text-small text-ink-2" data-testid="join-pin-empty">
          Find your postcode to place your shop on the map (optional).
        </p>
      )}
      {pinError ? (
        <p
          id={pinErrorId}
          role="alert"
          className="text-small text-danger"
          data-testid="join-pin-error"
        >
          {pinError}
        </p>
      ) : null}
    </fieldset>
  );
}

/** The optional Google Business link and Companies House number. */
export function LinkFields({
  field,
  country = "GB",
}: {
  field: FieldBinding;
  /**
   * DI-01: outside the UK the company number is the country's registration number, free text. The hint names it; the
   * label stays short, since "Company registration number" is cut at 320 px (P5-14).
   */
  country?: CountryCode;
}): React.JSX.Element {
  const uk = country === "GB";
  return (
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
          hint={COUNTRIES[country].companyNumber.hint}
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={
            uk ? APPLICATION_LIMITS.companiesHouseNumber : APPLICATION_LIMITS.companyNumberOutsideUk
          }
          {...field("companiesHouseNumber")}
          data-testid="join-companies-house"
        />
      </div>
    </div>
  );
}

/** The terms box (required) with links to the Shop Terms and Privacy Policy in a new tab; abroad also 18+ (IC-4). */
export function TermsField({
  country,
  checked,
  onCheckedChange,
  error,
}: {
  country: CountryCode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  error: string | undefined;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3" data-field="termsAccepted">
      <Checkbox
        label={`${country === "GB" ? "I agree" : "I am 18 or over and agree"} to the Moz Rewards Shop Terms and Privacy Policy. *`}
        checked={checked}
        onCheckedChange={onCheckedChange}
        error={error}
        data-testid="join-terms"
      />
      <p className="text-small text-ink-2 pl-10">
        Read the{" "}
        <a
          href={SHOP_TERMS_PATH}
          target="_blank"
          rel="noopener"
          className="hit-44 inline-flex min-h-10 items-center underline underline-offset-2"
        >
          Shop Terms
        </a>{" "}
        and the{" "}
        <a
          href={PRIVACY_PATH}
          target="_blank"
          rel="noopener"
          className="hit-44 inline-flex min-h-10 items-center underline underline-offset-2"
        >
          Privacy Policy
        </a>{" "}
        (open in a new tab).
      </p>
    </div>
  );
}
