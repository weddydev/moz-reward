"use client";

import { BellRing, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TextArea, TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { BroadcastBanner } from "@/features/broadcasts/BroadcastBanner";
import { counter } from "@/features/offers/editor-model";
import { BROADCAST_MESSAGES, BROADCAST_TEXT } from "@/lib/broadcast-text";
import { useHydrated } from "@/lib/use-hydrated";
import { StepUpDialog } from "../StepUpDialog";
import { createBroadcastAction, stepUpForBroadcastAction } from "./actions";
import {
  type ComposerFields,
  createdToast,
  draftOf,
  draftProblems,
  type FieldErrors,
  previewText,
  SHOW_DAY_OPTIONS,
} from "./view";

/** The fields in the order they appear, so focus goes to the first one that needs fixing. */
const FIELD_ORDER = ["title", "body", "when", "showDays"] as const;

/** A field's control: "when" is the date when scheduling, else the checked When choice. */
function fieldTarget(form: HTMLFormElement, key: (typeof FIELD_ORDER)[number]): HTMLElement | null {
  const byTest = (id: string) => form.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (key === "title") return byTest("broadcast-title");
  if (key === "body") return byTest("broadcast-body");
  if (key === "showDays") return byTest("broadcast-show-days");
  return (
    byTest("broadcast-day") ??
    form.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
  );
}

/** Under the composer's fields (NOTE 16): an admin's words reach every shop team's lock screen. */
export const LOCK_SCREEN_NOTE = `${BROADCAST_MESSAGES.lockScreens}: staff with push on see the title and the first line of the message.`;

/**
 * Compose a platform broadcast (P4-09; PRODUCT §16; plan docs/plans/p4-09.md §2 decisions 7 and 10, §5): title,
 * message, Send now or a UK date and time, and how many days the dashboard banner shows. Plain text, no links (the
 * shared rules, checked here before the code is asked for and again on the server). The preview is the dashboard's
 * own `BroadcastBanner` with the text as it will be stored. Sending asks for a fresh authenticator code bound to this
 * exact content (SHOULD 8), then creates it. Admin owner only (the page's gate and every action check again).
 */
export function BroadcastComposer({
  schedule,
}: {
  /** The "Schedule" fields' starting UK date and time. */
  schedule: { day: string; time: string };
}): React.JSX.Element {
  const router = useRouter();
  const [, start] = useTransition();
  // The fields stay disabled until React owns them, so nothing typed before hydration is lost (KI-20).
  const hydrated = useHydrated();
  const empty: ComposerFields = {
    title: "",
    body: "",
    when: "now",
    ...schedule,
    showDays: BROADCAST_TEXT.showDaysDefault,
  };
  const previewLabel = useId();
  const [fields, setFields] = useState<ComposerFields>(empty);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [tries, setTries] = useState(0);
  const whenError = useId();
  /** The draft the step-up dialog is confirming (a snapshot: edits after "Send" don't change what is confirmed). */
  const [pending, setPending] = useState<ComposerFields | null>(null);
  const preview = previewText(fields);
  const formRef = useRef<HTMLFormElement>(null);
  /** Set with a refusal's errors: after the render that shows them, focus goes to the first field to fix. */
  const focusFirst = useRef(false);

  // P4-C close QA: at 320 the messages are off-screen above Send; focusing the first field to fix scrolls it into view
  // (and clear of the dock) and a screen reader reads its error with it.
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    const form = formRef.current;
    if (!form) return;
    const target = FIELD_ORDER.map((key) => (errors[key] ? fieldTarget(form, key) : null)).find(
      (el) => el !== null,
    );
    target?.focus();
  }, [errors, tries]);

  const showErrors = (next: FieldErrors): void => {
    setErrors(next);
    setTries((n) => n + 1);
    focusFirst.current = true;
  };

  const set = <K extends keyof ComposerFields>(key: K, value: ComposerFields[K]): void => {
    setFields((f) => ({ ...f, [key]: value }));
    const field = key === "day" || key === "time" ? "when" : key;
    setErrors((errs) =>
      field in errs ? Object.fromEntries(Object.entries(errs).filter(([k]) => k !== field)) : errs,
    );
  };

  function review(): void {
    const checked = draftProblems(fields, new Date());
    if (!checked.ok) {
      showErrors(checked.errors);
      toast("Check the highlighted fields.", "error");
      return;
    }
    setErrors({});
    setPending(fields);
  }

  async function send(draft: ComposerFields): Promise<void> {
    const res = await createBroadcastAction(draftOf(draft));
    setPending(null);
    if (res.ok) {
      setFields(empty);
      toast(createdToast(draft.when, new Date(res.data.sendAt), new Date()), "success");
      start(() => {
        router.refresh();
      });
      return;
    }
    const fieldErrors = res.error.fieldErrors ?? {};
    const next: FieldErrors = {};
    for (const key of FIELD_ORDER) {
      const first = fieldErrors[key]?.[0];
      if (first) next[key] = first;
    }
    if (Object.keys(next).length > 0) showErrors(next);
    toast(res.error.message, "error");
  }

  return (
    <div className="flex flex-col gap-5">
      <form
        ref={formRef}
        noValidate
        className="flex flex-col gap-5"
        data-testid="broadcast-compose"
        data-hydrating={hydrated ? undefined : ""}
        onSubmit={(e) => {
          e.preventDefault();
          review();
        }}
      >
        <fieldset disabled={!hydrated} className="flex min-w-0 flex-col gap-4">
          <TextField
            label="Title"
            dir="auto"
            hint={counter(fields.title, BROADCAST_TEXT.title)}
            value={fields.title}
            onChange={(e) => {
              set("title", e.target.value);
            }}
            error={errors.title}
            errorKey={tries}
            data-testid="broadcast-title"
          />
          <TextArea
            label="Message"
            dir="auto"
            hint={counter(fields.body, BROADCAST_TEXT.body)}
            value={fields.body}
            onChange={(e) => {
              set("body", e.target.value);
            }}
            error={errors.body}
            errorKey={tries}
            data-testid="broadcast-body"
          />
          <p className="text-small text-ink-2">
            Plain text only: links, web addresses, emails and phone numbers can&apos;t be included.
          </p>
          <div
            className="bg-surface-2 flex items-start gap-3 rounded-md p-3"
            data-testid="broadcast-lock-screens"
          >
            <Icon icon={BellRing} size={18} className="text-gold-deep mt-0.5" />
            <p className="text-small">{LOCK_SCREEN_NOTE}</p>
          </div>
          <SegmentedControl<ComposerFields["when"]>
            label="When"
            value={fields.when}
            options={[
              { value: "now", label: "Send now" },
              { value: "at", label: "Schedule" },
            ]}
            onChange={(v) => {
              set("when", v);
            }}
            errorId={fields.when === "now" && errors.when ? whenError : undefined}
          />
          {fields.when === "at" ? (
            <div className="@container" data-testid="broadcast-when">
              <div className="grid gap-3 @sm:grid-cols-2">
                <TextField
                  label="Date (UK)"
                  type="date"
                  value={fields.day}
                  onChange={(e) => {
                    set("day", e.target.value);
                  }}
                  error={errors.when}
                  errorKey={tries}
                  data-testid="broadcast-day"
                />
                <TextField
                  label="Time (UK)"
                  type="time"
                  value={fields.time}
                  onChange={(e) => {
                    set("time", e.target.value);
                  }}
                  data-testid="broadcast-time"
                />
              </div>
            </div>
          ) : errors.when ? (
            <p
              id={whenError}
              role="alert"
              className="text-small text-danger"
              data-testid="broadcast-when-error"
            >
              {errors.when}
            </p>
          ) : null}
          <Select
            label="Show the banner for"
            hint="On every shop's dashboard, from when it sends."
            value={String(fields.showDays)}
            onChange={(e) => {
              set("showDays", Number(e.target.value));
            }}
            options={SHOW_DAY_OPTIONS}
            error={errors.showDays}
            errorKey={tries}
            data-testid="broadcast-show-days"
          />
        </fieldset>

        <div className="flex flex-col gap-2">
          <span id={previewLabel} className="text-small text-ink-2">
            How it looks on a shop&apos;s dashboard
          </span>
          {/* The dashboard's own banner as a labelled group (P4-C close, DECISIONS 12 Dec): the banner is a note, not
              a live region, so a screen reader user can check the preview and typing reads nothing aloud. */}
          <div role="group" aria-labelledby={previewLabel} data-testid="broadcast-preview">
            <BroadcastBanner title={preview.title} body={preview.body} />
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-small text-ink-2">
            Goes to the team of every active shop: inbox and push, never email.
          </p>
          <Button
            type="submit"
            disabled={!hydrated}
            icon={<Icon icon={Send} size={18} />}
            className="sm:shrink-0"
            data-testid="broadcast-submit"
          >
            {fields.when === "now" ? "Send now" : "Schedule"}
          </Button>
        </div>
      </form>
      <StepUpDialog
        open={pending !== null}
        description={
          pending?.when === "now"
            ? "This goes to every active shop's team now. Enter the code from your authenticator app."
            : "This goes to every active shop's team at the time you picked. Enter the code from your authenticator app."
        }
        confirm={pending?.when === "now" ? "Confirm and send" : "Confirm and schedule"}
        testId="broadcast-step-up"
        verify={(proof) => stepUpForBroadcastAction({ ...proof, ...draftOf(pending ?? fields) })}
        onClose={() => {
          setPending(null);
        }}
        onConfirmed={async () => {
          if (pending) await send(pending);
        }}
      />
    </div>
  );
}
