"use client";

import { Search } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { TextField } from "@/components/ui/TextField";
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import { findPostcodeAction, saveLocationAction } from "./actions";
import { PinMap } from "./PinMap";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

export type LocationView = {
  addressLine1: string;
  addressLine2: string;
  town: string;
  postcode: string;
  /** DI-01: the shop's country code (the UK when absent). */
  country?: CountryCode;
  location: LngLat | null;
};

/** A save is refused for a postcode that doesn't exist, so "not found" never points at the map. */
const FIND_MESSAGES = {
  invalid: "Enter a full UK postcode, for example NW1 7JR.",
  not_found: "We couldn't find that postcode. Check it and try again.",
  unavailable: "We can't look up postcodes right now. You can still move the pin on the map.",
} as const;
/** Postcodes down and no pin yet: there is no map to place one on (first set-up), so ask for a retry. */
const UNAVAILABLE_NO_PIN = "We can't look up postcodes right now. Try again in a few minutes.";

/**
 * Address and map pin (PRODUCT §14). "Find" looks the postcode up (postcodes.io through the server: 3 s timeout,
 * cached a day) and centres the map there; the owner then drags the pin onto the door. With postcodes.io down the
 * saved pin still moves by hand. The server checks the pin is in the UK and within 2 km of the postcode.
 */
export function LocationCard({
  shopId,
  initial,
  locked = false,
}: {
  shopId: string;
  initial: LocationView;
  /** The plan pauses edits (PlanLock disables the fields; the map is not a native control, so it's told). */
  locked?: boolean;
}): React.JSX.Element {
  const [form, setForm] = useState({
    addressLine1: initial.addressLine1,
    addressLine2: initial.addressLine2,
    town: initial.town,
    postcode: initial.postcode,
  });
  /** The pin the owner placed (or the saved one); null = "use the postcode's centre". */
  const [pin, setPin] = useState<LngLat | null>(initial.location);
  const [found, setFound] = useState<LngLat | null>(null);
  const [finding, setFinding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  const pinError = useId();
  const country = initial.country ?? "GB";
  const uk = country === "GB";
  // Outside the UK there is no lookup: the map opens on the country's centre (DI-01).
  const centre = pin ?? found ?? (uk ? null : COUNTRIES[country].centre);
  const unavailable = (): string => (centre ? FIND_MESSAGES.unavailable : UNAVAILABLE_NO_PIN);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    clearError(key);
  };

  async function find(): Promise<unknown> {
    clearError("postcode");
    clearError("pin");
    setNote(null);
    setFinding(true);
    try {
      const res = await findPostcodeAction({ shopId, postcode: form.postcode });
      if (!res.ok) {
        setNote(res.error.message);
        return false;
      }
      const answer = res.data;
      if (answer.kind === "found") {
        setForm((f) => ({ ...f, postcode: answer.postcode }));
        setFound(answer.centre);
        setPin(null);
        return true;
      }
      setNote(answer.kind === "unavailable" ? unavailable() : FIND_MESSAGES[answer.kind]);
      return false;
    } catch {
      setNote(unavailable());
      return false;
    } finally {
      setFinding(false);
    }
  }

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Location"
      description="Your address, and the pin customers use for directions."
      testId="settings-location"
      footer={
        <Button
          size={46}
          loading={busy}
          resultLabel="Saved"
          onClick={async () => {
            const out = await save(
              () => saveLocationAction({ shopId, ...form, pin }),
              "Location saved.",
            );
            if (out) setPin(out.location);
            return out;
          }}
          data-testid="settings-location-save"
        >
          Save location
        </Button>
      }
    >
      <div className="grid gap-4 sm:max-xl:grid-cols-2">
        {/* One field a row from 1280 px (the card is half the page); below, line 1 and the postcode row are full width (P5-14). */}
        <TextField
          className="sm:max-xl:col-span-2"
          label="Address line 1"
          autoComplete="address-line1"
          value={form.addressLine1}
          error={errors["addressLine1"]}
          errorKey={attempt}
          onChange={set("addressLine1")}
        />
        <TextField
          label="Address line 2"
          hint="Optional."
          autoComplete="address-line2"
          value={form.addressLine2}
          error={errors["addressLine2"]}
          errorKey={attempt}
          onChange={set("addressLine2")}
        />
        <TextField
          label="Town or city"
          autoComplete="address-level2"
          value={form.town}
          error={errors["town"]}
          errorKey={attempt}
          onChange={set("town")}
        />
        {uk ? (
          <div className="flex items-start gap-3 sm:max-xl:col-span-2">
            <TextField
              className="min-w-0 flex-1"
              label="Postcode"
              autoComplete="postal-code"
              autoCapitalize="characters"
              enterKeyHint="search"
              value={form.postcode}
              error={errors["postcode"]}
              errorKey={attempt}
              onChange={set("postcode")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void find();
                }
              }}
              data-testid="settings-postcode"
            />
            <Button
              className="mt-1.5"
              variant="orbit"
              size={46}
              celebrate={false}
              loading={finding}
              icon={<Icon icon={Search} size={16} />}
              onClick={find}
              data-testid="settings-postcode-find"
            >
              Find
            </Button>
          </div>
        ) : (
          <TextField
            className="sm:max-xl:col-span-2"
            label={COUNTRIES[country].postal.label}
            hint={`Optional. Like ${COUNTRIES[country].postal.example}.`}
            autoComplete="postal-code"
            inputMode="numeric"
            value={form.postcode}
            error={errors["postcode"]}
            errorKey={attempt}
            onChange={set("postcode")}
            data-testid="settings-postcode"
          />
        )}
      </div>
      {note ? (
        <p role="status" className="text-small text-ink-2" data-testid="settings-postcode-note">
          {note}
        </p>
      ) : null}
      {centre ? (
        <PinMap
          centre={centre}
          label="Your shop's location"
          onMove={(c) => {
            setPin(c);
            clearError("pin");
          }}
          testId="settings-pin-map"
          disabled={locked}
          errorId={errors["pin"] ? pinError : undefined}
        />
      ) : (
        <p className="text-body text-ink-2" data-testid="settings-pin-empty">
          Find your postcode to place the pin.
        </p>
      )}
      {errors["pin"] ? (
        <p
          id={pinError}
          role="alert"
          className="text-small text-danger"
          data-testid="settings-pin-error"
        >
          {errors["pin"]}
        </p>
      ) : null}
    </SettingsCard>
  );
}
