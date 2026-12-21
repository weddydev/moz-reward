"use client";

import { BellRing, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { counter, type FieldErrors, firstErrors } from "@/features/offers/editor-model";
import { ANNOUNCEMENT_LIMITS as L, formatDayTime } from "@/lib/announcements";
import { scheduleAnnouncementAction } from "./actions";
import { clockName, pushPreviewBody, quietHoursNote } from "./view";

type When = "now" | "at";

const EMPTY = { title: "", body: "", offerId: "" };

/**
 * Compose an announcement (P3-08; PRODUCT §14 "Announcements", §9): title, message, an optional link to one of the
 * shop's running offers, and Send now or a date and time on the shop's clock. Push + inbox only. The preview shows the push as the
 * lock screen will; the quota line says what a send now has left (the server checks the cap for the time picked).
 * Rendered for the owner only; `lock` is the plan's reason composing is paused (C-141), or null.
 */
export function AnnouncementComposer({
  shopId,
  shopName,
  offers,
  quotaLabel,
  usedByLabel = null,
  noneLeft,
  schedule,
  country = "GB",
  lock,
}: {
  shopId: string;
  shopName: string;
  offers: ReadonlyArray<{ id: string; title: string; ageRestricted: boolean }>;
  quotaLabel: string;
  /** "Used: Sam Patel (offer), 7 Dec, 14:05 · …" (P3-14: who used the slots); null when none counts. */
  usedByLabel?: string | null;
  /** A send now has no slot left (a later time may). */
  noneLeft: boolean;
  /** The "Schedule" fields' starting date and time, on the shop's clock. */
  schedule: { day: string; time: string };
  /** The shop's country: whose clock the times are on (DI-03; the server reads its own copy). */
  country?: string;
  lock: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [, start] = useTransition();
  const [fields, setFields] = useState(EMPTY);
  const [adultsOnly, setAdultsOnly] = useState(false);
  const [picked, setWhen] = useState<When>(noneLeft ? "at" : "now");
  // P3-C close QA Q6: with no slot left a send now can't go, so the form schedules (even if a refresh just used the
  // last slot while "Send now" was picked).
  const when: When = noneLeft ? "at" : picked;
  const [at, setAt] = useState(schedule);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [tries, setTries] = useState(0);
  const whenError = useId();
  const locked = lock !== null;
  const quiet = when === "at" ? quietHoursNote(at.day, at.time, country) : null;

  const set =
    (key: keyof typeof EMPTY) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): void => {
      setFields((f) => ({ ...f, [key]: e.target.value }));
      setErrors((errs) => (errs[key] ? { ...errs, [key]: undefined } : errs));
    };

  // P3-C close S2: a linked 18+ offer makes the announcement 18+ (the database sets it too).
  const linkedAdult = offers.find((o) => o.id === fields.offerId)?.ageRestricted ?? false;

  const submit = async (): Promise<void> => {
    if (busy || locked) return;
    setBusy(true);
    const res = await callAction(() =>
      scheduleAnnouncementAction({
        shopId,
        title: fields.title,
        body: fields.body,
        offerId: fields.offerId || null,
        adultsOnly: adultsOnly || linkedAdult,
        when: when === "now" ? { kind: "now" } : { kind: "at", day: at.day, time: at.time },
      }),
    );
    setBusy(false);
    if (res.ok) {
      setErrors({});
      setFields(EMPTY);
      setAdultsOnly(false);
      toast(
        when === "now"
          ? "Sending to your members now."
          : `Scheduled for ${formatDayTime(new Date(res.data.sendAt), undefined, country)}.`,
        "success",
      );
      start(() => {
        router.refresh();
      });
      return;
    }
    setErrors(firstErrors(res.error.fieldErrors));
    setTries((n) => n + 1);
    toast(
      res.error.code === "VALIDATION" && !res.error.fieldErrors?.["when"]
        ? "Check the highlighted fields."
        : res.error.message,
      "error",
    );
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      data-testid="announcement-compose"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={locked || busy} className="flex min-w-0 flex-col gap-4">
        <TextField
          label="Title"
          dir="auto"
          hint={counter(fields.title, L.title)}
          value={fields.title}
          onChange={set("title")}
          error={errors["title"]}
          errorKey={tries}
          data-testid="announcement-title"
        />
        <TextArea
          label="Message"
          dir="auto"
          hint={counter(fields.body, L.body)}
          value={fields.body}
          onChange={set("body")}
          error={errors["body"]}
          errorKey={tries}
          data-testid="announcement-body"
        />
        <Select
          label="Link to an offer (optional)"
          value={fields.offerId}
          onChange={set("offerId")}
          options={[
            { value: "", label: offers.length > 0 ? "No link" : "No offers running now" },
            ...offers.map((o) => ({ value: o.id, label: o.title })),
          ]}
          hint="Members who tap it open the offer. If it ends before the send, it goes without the link."
          error={errors["offerId"]}
          errorKey={tries}
          data-testid="announcement-offer"
        />
        <Switch
          checked={adultsOnly || linkedAdult}
          onCheckedChange={setAdultsOnly}
          disabled={linkedAdult}
          label="18+ only"
          description={
            linkedAdult
              ? "The linked offer is 18+, so only members who confirmed they're 18 or over get this."
              : "For alcohol and other age-restricted news. Only members who confirmed they're 18 or over get it."
          }
        />
        <SegmentedControl<When>
          label="When"
          value={when}
          options={[
            { value: "now", label: "Send now", disabled: locked || noneLeft },
            { value: "at", label: "Schedule", disabled: locked },
          ]}
          onChange={setWhen}
          errorId={when === "now" && errors["when"] ? whenError : undefined}
        />
        {noneLeft && !locked ? (
          <p className="text-small text-ink-2" data-testid="announcement-none-left">
            Both of this week&apos;s notices are used, so Send now is off. Schedule it for after a
            slot frees.
          </p>
        ) : null}
        {when === "at" ? (
          <div className="@container flex flex-col gap-2" data-testid="announcement-when">
            <div className="grid gap-3 @sm:grid-cols-2">
              <TextField
                label={`Date (${clockName(country)})`}
                type="date"
                value={at.day}
                onChange={(e) => {
                  setAt((a) => ({ ...a, day: e.target.value }));
                }}
                error={errors["when"]}
                errorKey={tries}
                data-testid="announcement-day"
              />
              <TextField
                label={`Time (${clockName(country)})`}
                type="time"
                value={at.time}
                onChange={(e) => {
                  setAt((a) => ({ ...a, time: e.target.value }));
                }}
                data-testid="announcement-time"
              />
            </div>
            {quiet ? (
              <p className="text-small text-ink-2" data-testid="announcement-quiet">
                {quiet}
              </p>
            ) : null}
          </div>
        ) : errors["when"] ? (
          <p
            id={whenError}
            role="alert"
            className="text-small text-danger"
            data-testid="announcement-when-error"
          >
            {errors["when"]}
          </p>
        ) : null}
      </fieldset>

      <div className="flex flex-col gap-2">
        <span className="text-small text-ink-2">How it looks on a phone</span>
        <div
          className="bg-surface-2 flex items-start gap-3 rounded-md p-3"
          data-testid="announcement-preview"
        >
          <span
            aria-hidden="true"
            className="bg-champagne text-gold-deep grid size-9 shrink-0 place-items-center rounded-sm"
          >
            <Icon icon={BellRing} size={18} />
          </span>
          <div className="flex min-w-0 flex-col">
            <p className="text-body min-w-0 font-semibold [overflow-wrap:anywhere]" dir="auto">
              {fields.title.trim() || "Your title"}
            </p>
            <p className="text-small text-ink-2 line-clamp-3 [overflow-wrap:anywhere]" dir="auto">
              {pushPreviewBody(shopName, fields.body)}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p
            className={noneLeft ? "text-small text-ink" : "text-small text-ink-2"}
            data-testid="announcement-quota"
          >
            This week: <span className="tabular font-semibold">{quotaLabel}</span> · offer
            notifications count too
          </p>
          {usedByLabel ? (
            <p
              className="text-caption text-ink-2 [overflow-wrap:anywhere]"
              data-testid="announcement-quota-used"
            >
              {usedByLabel}
            </p>
          ) : null}
        </div>
        <Button
          type="submit"
          loading={busy}
          disabled={locked}
          icon={<Icon icon={Send} size={18} />}
          data-testid="announcement-submit"
        >
          {when === "now" ? "Send now" : "Schedule"}
        </Button>
      </div>
    </form>
  );
}
