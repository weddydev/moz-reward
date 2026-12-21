"use client";

import { Plus, Trash2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { type SyntheticEvent, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { withNetworkGuard } from "@/features/auth/network";
import { SignInAgain } from "@/features/auth/SignInAgain";
import { PlanLock } from "@/features/dashboard/PlanLock";
import { type CountryCode, ruleClock } from "@/lib/countries";
import {
  canonicalHappyHours,
  HAPPY_HOUR_LIMITS,
  HAPPY_HOUR_PERCENTS,
  type HappyHourPercent,
  type HappyHours,
  type HappyHourWindow,
  happyHourProblems,
  multiplierLabel,
  suggestNewWindow,
  type Weekday,
  WEEKDAY_NAMES,
  WEEKDAYS,
} from "@/lib/loyalty/happy-hour";
import { useHydrated } from "@/lib/use-hydrated";
import { saveHappyHoursAction } from "./actions";

const DAY_OPTIONS = WEEKDAYS.map((d) => ({ value: String(d), label: WEEKDAY_NAMES[d] }));
const PERCENT_OPTIONS = HAPPY_HOUR_PERCENTS.map((p) => ({
  value: String(p) as `${HappyHourPercent}`,
  label: multiplierLabel(p),
}));

/**
 * Happy hour gold on the Loyalty programme page (P3-09, PRODUCT §10, §14): weekday windows in UK time with a 1.5×,
 * 2× or 3× multiplier, a pause switch and the optional start notice. Saving appends a programme version with the new
 * windows (`saveHappyHoursAction`); a request keeps the multiplier in force when the customer asked. The checks
 * across windows run here as you type (the same `happyHourProblems` the server applies) and again on the server.
 */
export function HappyHourEditor({
  shopId,
  version,
  happyHours,
  planLock = null,
  country = "GB",
}: {
  shopId: string;
  /** The programme version the editor was opened on (0 = no programme yet: the editor waits for one). */
  version: number;
  happyHours: HappyHours;
  planLock?: string | null;
  /** DI-03: the shop's country: the windows run on UK time (T-31), named "London time" outside the UK. */
  country?: CountryCode;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const initial = useMemo(() => canonicalHappyHours(happyHours), [happyHours]);
  const [draft, setDraft] = useState<HappyHours>(initial);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const problems = happyHourProblems(draft.windows);
  const errorAt = (i: number, field: "day" | "start" | "end"): string | undefined =>
    problems.find((p) => p.index === i && p.field === field)?.message ??
    serverErrors[`windows.${String(i)}.${field}`];

  const setWindow = (i: number, patch: Partial<HappyHourWindow>): void => {
    setServerErrors({});
    setDraft((d) => ({
      ...d,
      windows: d.windows.map((w, j) => (j === i ? { ...w, ...patch } : w)),
    }));
  };

  async function save(e: SyntheticEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (inFlight.current || problems.length > 0) return;
    inFlight.current = true;
    setSaving(true);
    setServerErrors({});
    setFormError(null);
    setSignIn(false);
    const res = await withNetworkGuard(() =>
      saveHappyHoursAction({ shopId, baseVersion: version, happyHours: draft }),
    );
    inFlight.current = false;
    setSaving(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    if (!res.value.ok) {
      const { error } = res.value;
      const next: Record<string, string> = {};
      for (const [key, messages] of Object.entries(error.fieldErrors ?? {})) {
        if (messages[0]) next[key.replace(/^happyHours\./, "")] = messages[0];
      }
      setServerErrors(next);
      setFormError(error.message);
      setSignIn(error.code === "UNAUTHENTICATED");
      return;
    }
    if (res.value.data.kind === "unchanged") {
      toast("No changes to save.");
      return;
    }
    // The server keeps windows sorted by day and start; show them in that order.
    setDraft(canonicalHappyHours(draft));
    toast("Happy hours saved. They apply from now.", "success");
    router.refresh();
  }

  if (version === 0) {
    return (
      <Card className="flex flex-col gap-2 p-4 md:p-6" data-testid="happy-hour-editor">
        <h2 className="text-h3 flex items-center gap-2">
          <Zap aria-hidden="true" className="size-5" strokeWidth={1.5} />
          Happy hour
        </h2>
        <p className="text-small text-ink-2">
          Set up your loyalty programme first, then add happy hours.
        </p>
      </Card>
    );
  }

  const suggestion = suggestNewWindow(draft.windows);
  const full = draft.windows.length >= HAPPY_HOUR_LIMITS.total || suggestion === null;
  return (
    <form
      onSubmit={(e) => void save(e)}
      noValidate
      aria-labelledby="happy-hour-title"
      data-testid="happy-hour-editor"
    >
      <PlanLock reason={planLock}>
        <fieldset disabled={!hydrated} className="contents">
          <Card className="flex flex-col gap-4 p-4 md:p-6">
            <div className="flex flex-col gap-1">
              <h2 id="happy-hour-title" className="text-h3 flex items-center gap-2">
                <Zap aria-hidden="true" className="size-5" strokeWidth={1.5} />
                Happy hour
              </h2>
              <p className="text-small text-ink-2">
                Extra gold at quiet times. {ruleClock(country)}; a window starts and ends on the
                same day. A request counts at the time the customer sent it.
              </p>
            </div>

            {draft.windows.length === 0 ? (
              <p className="text-small text-ink-2" data-testid="happy-hour-empty">
                No happy hours yet.
              </p>
            ) : (
              <ul className="flex flex-col gap-4" aria-label="Happy hour windows">
                {draft.windows.map((w, i) => (
                  <li
                    // Rows have no id of their own; the index is stable while editing (removal re-keys the rest).

                    key={i}
                    className="border-line flex flex-col gap-3 border-t pt-4 first:border-0 first:pt-0"
                    data-testid="happy-hour-window"
                  >
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-start">
                      <Select
                        label="Day"
                        options={DAY_OPTIONS}
                        value={String(w.day)}
                        error={errorAt(i, "day")}
                        onChange={(e) => {
                          setWindow(i, { day: Number(e.target.value) as Weekday });
                        }}
                      />
                      <TextField
                        label="Starts"
                        type="time"
                        step={60}
                        value={w.start}
                        error={errorAt(i, "start")}
                        onChange={(e) => {
                          setWindow(i, { start: e.target.value });
                        }}
                      />
                      <TextField
                        label="Ends"
                        type="time"
                        step={60}
                        value={w.end}
                        error={errorAt(i, "end")}
                        onChange={(e) => {
                          setWindow(i, { end: e.target.value });
                        }}
                      />
                    </div>
                    {/* P3-D close D3: the multiplier's caption is visible, and the remove button shares its row. */}
                    <div className="flex items-end gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-2">
                        <span className="text-small font-semibold">Gold multiplier</span>
                        {/* Capped from 640px: five short choices don't stretch across a wide card (P3-14
                            design L5); the remove button keeps its place at the row's end. */}
                        <div className="sm:max-w-sm" data-testid="happy-hour-multiplier">
                          <SegmentedControl
                            label="Gold multiplier"
                            options={PERCENT_OPTIONS}
                            value={String(w.percent) as `${HappyHourPercent}`}
                            onChange={(v) => {
                              setWindow(i, { percent: Number(v) as HappyHourPercent });
                            }}
                          />
                        </div>
                      </div>
                      <IconButton
                        label={`Remove the ${WEEKDAY_NAMES[w.day]} window`}
                        icon={Trash2}
                        className="shrink-0"
                        onClick={() => {
                          setServerErrors({});
                          setDraft((d) => ({ ...d, windows: d.windows.filter((_, j) => j !== i) }));
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div>
              <Button
                type="button"
                variant="orbit"
                icon={<Icon icon={Plus} size={16} />}
                disabled={full}
                celebrate={false}
                onClick={() => {
                  if (suggestion) setDraft((d) => ({ ...d, windows: [...d.windows, suggestion] }));
                }}
              >
                Add a window
              </Button>
              {full ? (
                <p className="text-caption text-ink-2 mt-2">
                  That&apos;s the most windows a programme can have.
                </p>
              ) : null}
            </div>

            <Switch
              label="Pause happy hours"
              description="No window applies while paused. Your windows are kept."
              checked={draft.paused}
              onCheckedChange={(paused) => {
                setDraft((d) => ({ ...d, paused }));
              }}
            />
            <Switch
              label="Tell members when it starts"
              description={`A notice to members who accept offers from you. It uses one of your 2 notices a week. No push between 9pm and 8am${country === "GB" ? "" : `, ${ruleClock(country)}`}.`}
              checked={draft.notify}
              onCheckedChange={(notify) => {
                setDraft((d) => ({ ...d, notify }));
              }}
            />

            {formError ? (
              <p role="alert" className="text-small text-danger">
                {formError}
                {signIn ? (
                  <>
                    {" "}
                    <SignInAgain base="/staff/sign-in" testId="happy-hour-sign-in" />
                  </>
                ) : null}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                loading={saving}
                disabled={!dirty || saving || problems.length > 0}
                data-testid="happy-hour-save"
              >
                Save happy hours
              </Button>
              {dirty ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setDraft(initial);
                    setServerErrors({});
                    setFormError(null);
                    setSignIn(false);
                  }}
                >
                  Discard changes
                </Button>
              ) : null}
            </div>
          </Card>
        </fieldset>
      </PlanLock>
    </form>
  );
}
