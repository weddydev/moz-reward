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
import { type CountryCode, countryName, ruleClock } from "@/lib/countries";
import {
  canonicalHappyHours,
  HAPPY_HOUR_LIMITS,
  HAPPY_HOUR_MESSAGES,
  HAPPY_HOUR_PERCENTS,
  type HappyHourPercent,
  type HappyHours,
  type HappyHourWindow,
  happyHourProblems,
  multiplierLabel,
  type Weekday,
  WEEKDAY_NAMES,
  WEEKDAYS,
} from "@/lib/loyalty/happy-hour";
import { suggestNewWindow, toShopClock } from "@/lib/loyalty/happy-hour-edit";
import { useHydrated } from "@/lib/use-hydrated";
import { saveHappyHoursAction } from "./actions";

const DAY_OPTIONS = WEEKDAYS.map((d) => ({ value: String(d), label: WEEKDAY_NAMES[d] }));
const PERCENT_OPTIONS = HAPPY_HOUR_PERCENTS.map((p) => ({
  value: String(p) as `${HappyHourPercent}`,
  label: multiplierLabel(p),
}));

/**
 * Happy hour gold on the Loyalty programme page (P3-09, PRODUCT §10, §14): weekday windows with a 1.5×, 2× or 3×
 * multiplier, a pause switch and the optional start notice. Saving appends a programme version with the new
 * windows (`saveHappyHoursAction`); a request keeps the multiplier in force when the customer asked. The checks
 * across windows run here as you type (the same `happyHourProblems` the server applies) and again on the server.
 *
 * IC-3: a shop in the UK sets UK time, any other its own country's (`clock`, always sent). Hours still on London time
 * there (saved before IC-3) open changed to the shop's time, for the owner to check and save; until then the saved ones
 * go on. Paused ones open with their times as they are (`toShopClock`), so their line asks for a check of the times.
 */
export function HappyHourEditor({
  shopId,
  version,
  happyHours,
  serverNow,
  planLock = null,
  country = "GB",
}: {
  shopId: string;
  /** The programme version the editor was opened on (0 = no programme yet: the editor waits for one). */
  version: number;
  happyHours: HappyHours;
  /** The server's time (ISO), for London's difference to the shop's clock today. */
  serverNow: string;
  planLock?: string | null;
  /** The shop's country, from its row: whose clock the windows are on. */
  country?: CountryCode;
}): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const clock = country === "GB" ? undefined : country;
  const initial = useMemo(
    () =>
      clock ? toShopClock(happyHours, clock, new Date(serverNow)) : canonicalHappyHours(happyHours),
    [happyHours, clock, serverNow],
  );
  /** Saved without the shop's clock: the rows are read on it now, and nobody has checked and saved them yet. */
  const moved = clock !== undefined && !happyHours.clock && happyHours.windows.length > 0;
  const [draft, setDraft] = useState<HappyHours>(initial);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const edited = JSON.stringify(draft) !== JSON.stringify(initial);
  const dirty = edited || moved;
  const problems = happyHourProblems(draft.windows);
  // L5: more than 21 in all always means more than 3 on some day, so this covers both limits.
  const splitTooMany = moved && problems.some((p) => p.message === HAPPY_HOUR_MESSAGES.perDay);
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
                Extra gold at quiet times. {clock ? `${countryName(clock)} time` : ruleClock("GB")};
                a window starts and ends on the same day. A request counts at the time the customer
                sent it.
              </p>
            </div>

            {moved ? (
              <div
                className="border-gold bg-champagne text-body flex flex-col gap-1 rounded-md border px-4 py-3"
                data-testid="happy-hour-moved"
              >
                <p className="font-semibold">
                  {happyHours.paused
                    ? `Check these times: they are read in ${countryName(clock)} time from now on.`
                    : "These hours are now in your shop's own time. Check them and save."}
                </p>
                {splitTooMany ? (
                  <p role="alert">
                    Hours that run past midnight were split in two at midnight, and that makes more
                    than {HAPPY_HOUR_LIMITS.perDay} windows on one day. Remove or move some, then
                    save.
                  </p>
                ) : null}
              </div>
            ) : null}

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
              description={`A notice to members who accept offers from you. It uses one of your 2 notices a week. No push between 9pm and 8am${country === "GB" ? "" : ", your time"}.`}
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
              {edited ? (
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
