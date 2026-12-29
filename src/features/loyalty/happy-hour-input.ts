/**
 * Strict validation of the happy-hour editor (P3-09, ENGINEERING §4 step 2). The shape is checked here; the rules
 * across windows (end after start, overlaps, 3 a day) are `happyHourProblems`, applied by `saveHappyHours`, which
 * returns field errors keyed `windows.<i>.<field>`.
 */
import { z } from "zod";
import {
  HAPPY_HOUR_CLOCKS,
  HAPPY_HOUR_LIMITS,
  HAPPY_HOUR_PERCENTS,
  WEEKDAYS,
} from "@/lib/loyalty/happy-hour";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time like 15:00.");

const window = z
  .object({
    day: z.union(WEEKDAYS.map((d) => z.literal(d))),
    start: time,
    end: time,
    percent: z.union(
      HAPPY_HOUR_PERCENTS.map((p) => z.literal(p)),
      {
        error: "Choose 1.5×, 2× or 3×.",
      },
    ),
  })
  .strict();

/** The windows, pause and notice switches (also the E2E test API's `shop.happyHours`). */
export const happyHoursInput = z
  .object({
    paused: z.boolean(),
    notify: z.boolean(),
    windows: z
      .array(window)
      .max(HAPPY_HOUR_LIMITS.total, `At most ${String(HAPPY_HOUR_LIMITS.total)} windows.`),
    // IC-3: missing = London. `saveHappyHours` takes only the shop's own country's.
    clock: z.enum(HAPPY_HOUR_CLOCKS).exactOptional(),
  })
  .strict();

export const saveHappyHoursInput = z
  .object({
    shopId: z.uuid(),
    baseVersion: z.number().int().min(1).max(1_000_000),
    happyHours: happyHoursInput,
  })
  .strict();
