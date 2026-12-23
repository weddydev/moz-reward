"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { SEGMENT_LABELS } from "@/features/customers/view";
import { privateOfferReach } from "@/lib/announcements";
import { OFFER_LIMITS, OFFER_SEGMENTS, type OfferSegment } from "@/lib/offers/rules";
import { addLondonDays } from "@/lib/time";
import { sendPrivateOfferAction } from "./actions";
import { callAction } from "./call-action";
import {
  counter,
  DEFAULT_END_TIME,
  DEFAULT_OFFER_DAYS,
  type FieldErrors,
  firstErrors,
  fromShopFields,
  shopFields,
} from "./editor-model";
import type { PrivateTarget } from "./SendPrivateOffer";

/** The private offer's fields; it starts when sent (P3-06). */
export function PrivateOfferForm({
  shopId,
  target,
  country,
  onSent,
}: {
  shopId: string;
  target: PrivateTarget;
  country: string | undefined;
  onSent: () => void;
}): React.JSX.Element {
  // The Customers page: the tab the owner is on, or no group yet. Nothing is chosen for them.
  const [segment, setSegment] = useState<OfferSegment | "">(
    "segment" in target ? (target.segment ?? "") : "",
  );
  const [reach] = useState(() => privateOfferReach(new Date(), country));
  const needsGroup = "segment" in target && segment === "";
  const needsGroupId = useId();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [terms, setTerms] = useState("");
  const [endDate, setEndDate] = useState(
    () => shopFields(addLondonDays(new Date(), DEFAULT_OFFER_DAYS), country).date,
  );
  const [endTime, setEndTime] = useState(DEFAULT_END_TIME);
  const [adults, setAdults] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  const submit = async (e: React.SubmitEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (busy || needsGroup) return;
    const endsAt = fromShopFields(endDate, endTime, country);
    setFormError(null);
    if (!endsAt) {
      setErrors({ endsAt: "Choose an end date and time." });
      setTries((n) => n + 1);
      return;
    }
    setBusy(true);
    const res = await callAction(() =>
      sendPrivateOfferAction({
        shopId,
        title,
        description,
        terms,
        endsAt: endsAt.toISOString(),
        ageRestricted: adults,
        target:
          "name" in target
            ? { membershipId: target.membershipId }
            : { segment: segment as OfferSegment },
      }),
    );
    setBusy(false);
    if (res.ok) {
      toast(res.data.message);
      onSent();
      return;
    }
    const fields = firstErrors(res.error.fieldErrors);
    setErrors(fields);
    setTries((n) => n + 1);
    if (Object.keys(fields).length === 0) setFormError(res.error.message);
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => void submit(e)}
      noValidate
      data-testid="private-offer-form"
    >
      {"segment" in target ? (
        <Select
          label="Who gets it"
          placeholder="Choose a group"
          hint={needsGroup ? "Nothing is sent until you choose." : undefined}
          value={segment}
          options={OFFER_SEGMENTS.map((value) => ({ value, label: SEGMENT_LABELS[value] }))}
          onChange={(e) => {
            setSegment(e.target.value as OfferSegment);
          }}
          data-testid="private-offer-segment"
        />
      ) : null}
      <TextField
        label="Title"
        hint={counter(title, OFFER_LIMITS.title)}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
        }}
        error={errors["title"]}
        errorKey={tries}
        data-testid="private-offer-title"
      />
      <TextArea
        label="What they get"
        hint={counter(description, OFFER_LIMITS.description)}
        value={description}
        onChange={(e) => {
          setDescription(e.target.value);
        }}
        error={errors["description"]}
        errorKey={tries}
        data-testid="private-offer-description"
      />
      <TextArea
        label="Terms (optional)"
        hint={counter(terms, OFFER_LIMITS.terms)}
        value={terms}
        onChange={(e) => {
          setTerms(e.target.value);
        }}
        error={errors["terms"]}
        errorKey={tries}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Valid until"
          type="date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
          }}
          error={errors["endsAt"]}
          errorKey={tries}
          data-testid="private-offer-end"
        />
        <TextField
          label="Time"
          type="time"
          value={endTime}
          onChange={(e) => {
            setEndTime(e.target.value);
          }}
        />
      </div>
      <Switch
        checked={adults}
        onCheckedChange={setAdults}
        label="Adults only (18+)"
        description="For alcohol or anything else for over-18s."
      />
      <p className="text-small text-ink-2" data-testid="private-offer-reach">
        {reach} They can accept or skip it.
      </p>
      {formError ? (
        <p role="alert" className="text-small text-danger" data-testid="private-offer-error">
          {formError}
        </p>
      ) : null}
      {needsGroup ? (
        <p id={needsGroupId} className="text-small text-ink-2 text-center">
          Choose who gets it first, at the top.
        </p>
      ) : null}
      <Button
        type="submit"
        block
        loading={busy}
        disabled={needsGroup}
        aria-describedby={needsGroup ? needsGroupId : undefined}
        data-testid="private-offer-send"
      >
        Send offer
      </Button>
    </form>
  );
}
