"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import { TextField } from "@/components/ui/TextField";
import { callAction } from "@/features/offers/call-action";
import { createFeaturedSlotAction, editFeaturedSlotAction } from "./actions";
import {
  bookingDefaults,
  type SlotFields,
  slotFields,
  type SlotRowView,
  windowFromFields,
} from "./rows";

type Errors = Partial<Record<"shopCode" | "startsAt" | "endsAt", string>>;

/**
 * Booking a Featured slot, or moving one (P3-13): UK date and time fields for the start and end (end exclusive). A
 * running slot's start can't move, so only its end is editable. One request id per booking dialog, so a retry or a
 * double submit books once. The server says why a window doesn't fit (full, the shop's state, too long, past).
 */
export function SlotDialog({
  slot,
  onClose,
  onDone,
}: {
  /** The slot to move; null books a new one. */
  slot: SlotRowView | null;
  onClose: () => void;
  onDone: (message: string) => void;
}): React.JSX.Element {
  const formId = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [shopCode, setShopCode] = useState("");
  const [fields, setFields] = useState<SlotFields>(() =>
    slot
      ? slotFields({ startsAt: new Date(slot.startsAt), endsAt: new Date(slot.endsAt) })
      : bookingDefaults(new Date()),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const started = slot?.phase === "running";

  const set = (key: keyof SlotFields) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setFields((f) => ({ ...f, [key]: e.target.value }));
    setErrors({});
  };

  async function save(): Promise<void> {
    setFormError(null);
    const w = windowFromFields(fields);
    if (!w.ok) {
      setErrors({ [w.field]: w.message });
      setTries((t) => t + 1);
      return;
    }
    setBusy(true);
    // A running slot keeps its exact start (the fields hold minutes; the server compares the instant).
    const startsAt = slot && started ? slot.startsAt : w.startsAt;
    const res = slot
      ? await callAction(() =>
          editFeaturedSlotAction({ slotId: slot.id, startsAt, endsAt: w.endsAt }),
        )
      : await callAction(() =>
          createFeaturedSlotAction({ shopCode, startsAt, endsAt: w.endsAt, requestId }),
        );
    setBusy(false);
    if (res.ok) {
      onDone(slot ? `Slot for ${slot.shop} moved.` : "Slot booked.");
      return;
    }
    const next: Errors = {};
    for (const key of ["shopCode", "startsAt", "endsAt"] as const) {
      const message = res.error.fieldErrors?.[key]?.[0];
      if (message) next[key] = message;
    }
    setErrors(next);
    setFormError(Object.keys(next).length > 0 ? null : res.error.message);
    setTries((t) => t + 1);
  }

  return (
    <ResponsiveDialog
      open
      onClose={onClose}
      title={slot ? `Move the slot for ${slot.shop}` : "Book a Featured slot"}
      description={
        started
          ? "This slot is running, so only its end can change. Times are UK time."
          : "At most three shops are featured at any moment. Times are UK time; the slot ends at its end time."
      }
      footer={
        <Button block type="submit" form={formId} loading={busy} data-testid="featured-save">
          {slot ? "Save changes" : "Book slot"}
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        noValidate
        data-testid="featured-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        {slot ? null : (
          <TextField
            label="Shop code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={16}
            value={shopCode}
            onChange={(e) => {
              setShopCode(e.target.value);
              setErrors({});
            }}
            error={errors.shopCode}
            errorKey={tries}
            hint="On the shop's page in Shops."
            data-testid="featured-shop-code"
          />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Starts on"
            type="date"
            value={fields.startDate}
            onChange={set("startDate")}
            disabled={started}
            error={errors.startsAt}
            errorKey={tries}
            data-testid="featured-start-date"
          />
          <TextField
            label="Start time"
            type="time"
            value={fields.startTime}
            onChange={set("startTime")}
            disabled={started}
            data-testid="featured-start-time"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Ends on"
            type="date"
            value={fields.endDate}
            onChange={set("endDate")}
            error={errors.endsAt}
            errorKey={tries}
            data-testid="featured-end-date"
          />
          <TextField
            label="End time"
            type="time"
            value={fields.endTime}
            onChange={set("endTime")}
            data-testid="featured-end-time"
          />
        </div>
        {formError ? (
          <p role="alert" className="text-small text-danger" data-testid="featured-error">
            {formError}
          </p>
        ) : null}
      </form>
    </ResponsiveDialog>
  );
}
