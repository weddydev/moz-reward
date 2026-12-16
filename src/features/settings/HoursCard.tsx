"use client";

import { Copy, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import type { HoursInput } from "@/lib/shop-settings";
import { saveHoursAction } from "./actions";
import {
  addWindow,
  canAddWindow,
  copyDay,
  dayLine,
  fromWeek,
  isOvernight,
  toWeek,
  WEEKDAYS,
  type DayHours,
  type HoursWindow,
} from "./hours-model";
import { SettingsCard } from "./SettingsCard";
import { useSettingsSave } from "./use-settings-save";

const WEEKDAY_NUMBERS = [2, 3, 4, 5] as const;

/**
 * Opening hours (PRODUCT §14): up to three opening times a day, a day with none is closed, and a closing time at or
 * before the opening time runs past midnight ("next day"). The server checks overlaps, including an overnight
 * window running into the next day's first one, and names the day.
 */
export function HoursCard({
  shopId,
  initial,
}: {
  shopId: string;
  initial: HoursInput[];
}): React.JSX.Element {
  const [week, setWeek] = useState<DayHours[]>(() => toWeek(initial));
  const { busy, errors, attempt, clearError, signedOut, save } = useSettingsSave();
  const ids = useId();

  const setDay = (weekday: number, f: (d: DayHours) => DayHours): void => {
    setWeek((w) => w.map((d) => (d.weekday === weekday ? f(d) : d)));
    clearError(`day${String(weekday)}`);
  };
  const setWindow = (weekday: number, i: number, patch: Partial<HoursWindow>): void => {
    setDay(weekday, (d) => ({
      ...d,
      windows: d.windows.map((w, j) => (j === i ? { ...w, ...patch } : w)),
    }));
  };

  return (
    <SettingsCard
      signedOut={signedOut}
      title="Opening hours"
      description="A day with no opening times shows as closed. A closing time earlier than the opening time runs past midnight."
      testId="settings-hours"
      footer={
        <>
          <Button
            variant="orbit"
            size={46}
            celebrate={false}
            icon={<Icon icon={Copy} size={16} />}
            onClick={() => {
              setWeek((w) => copyDay(w, 1, WEEKDAY_NUMBERS));
              for (const n of WEEKDAY_NUMBERS) clearError(`day${String(n)}`);
            }}
            data-testid="settings-hours-copy"
          >
            Copy Monday to Tue–Fri
          </Button>
          <Button
            size={46}
            loading={busy}
            resultLabel="Saved"
            onClick={() =>
              save(() => saveHoursAction({ shopId, rows: fromWeek(week) }), "Opening hours saved.")
            }
            data-testid="settings-hours-save"
          >
            Save hours
          </Button>
        </>
      }
    >
      <ul className="divide-line flex flex-col divide-y">
        {week.map((d) => {
          const day = WEEKDAYS.find((w) => w.weekday === d.weekday);
          const label = day?.label ?? "";
          const error = errors[`day${String(d.weekday)}`];
          const errorId = `${ids}-${String(d.weekday)}`;
          // The message is about the day's times together: each of them is marked and says it.
          const invalid = error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
          return (
            <li
              key={d.weekday}
              className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
              data-testid={`settings-hours-day-${String(d.weekday)}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-body font-semibold">{label}</h3>
                <span className="text-small text-ink-2" data-testid="settings-hours-summary">
                  {dayLine(d)}
                </span>
              </div>
              {d.windows.map((w, i) => (
                <div key={i} className="flex flex-wrap items-start gap-3">
                  <TextField
                    className="grow basis-44 sm:max-w-52"
                    type="time"
                    label={`${label} opens`}
                    value={w.opens}
                    {...invalid}
                    onChange={(e) => {
                      setWindow(d.weekday, i, { opens: e.target.value });
                    }}
                  />
                  <TextField
                    className="grow basis-44 sm:max-w-52"
                    type="time"
                    label={`${label} closes`}
                    value={w.closes}
                    {...invalid}
                    hint={isOvernight(w) ? "Next day" : undefined}
                    onChange={(e) => {
                      setWindow(d.weekday, i, { closes: e.target.value });
                    }}
                  />
                  <IconButton
                    className="mt-0.5"
                    icon={Trash2}
                    label={`Remove ${label} opening time ${String(i + 1)}`}
                    onClick={() => {
                      setDay(d.weekday, (x) => ({
                        ...x,
                        windows: x.windows.filter((_, j) => j !== i),
                      }));
                    }}
                  />
                </div>
              ))}
              {canAddWindow(d) ? (
                <div>
                  <Button
                    variant="ghost"
                    size={46}
                    celebrate={false}
                    icon={<Icon icon={Plus} size={16} />}
                    onClick={() => {
                      setDay(d.weekday, addWindow);
                    }}
                    aria-label={`Add an opening time on ${label}`}
                  >
                    {d.windows.length === 0 ? "Open this day" : "Add opening time"}
                  </Button>
                </div>
              ) : null}
              {error ? (
                <p id={errorId} role="alert" className="text-small text-danger" key={attempt}>
                  {error}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </SettingsCard>
  );
}
