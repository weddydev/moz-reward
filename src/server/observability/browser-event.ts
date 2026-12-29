import "server-only";
import { z } from "zod";

/**
 * What a browser error report may hold when it leaves our server (P5-14 security review): the event is rebuilt from
 * these fields and everything else is dropped (contexts, extra, frame variables, source lines, mechanism data, any
 * field a new SDK adds). A named field of the wrong type makes the whole event malformed. Texts and addresses are
 * scrubbed after this (`scrubEvent`); environment, release and tags are the server's own (tunnel.ts).
 */
/** Longest text kept: scrubbing costs more than its length, and an envelope is up to 64 KB. */
export const MAX_TEXT = 8_192;
/** What a spaced phone number is made of (src/lib/phone-digits.ts). */
const PHONE_PART = /[\p{Nd}\s().\/+\-\u2010-\u2015\u2212\uFF0B\uFF0D]/u;

/**
 * A text cut to MAX_TEXT so that the scrubber still recognises all that is left: half an email, link or token is just a
 * word to it, so the word at the cut goes, and the phone digits before it. A query's bound values go whole (the
 * frames that end them are cut off). Walks back from the cut, so it takes no longer than the text it drops.
 */
function cutText(value: string): string {
  if (value.length <= MAX_TEXT) return value;
  let end = MAX_TEXT;
  while (end > 0 && !/\s/.test(value.charAt(end - 1))) end--;
  while (end > 0 && PHONE_PART.test(value.charAt(end - 1))) end--;
  const kept = value.slice(0, end);
  const values = kept.indexOf("\nparams:");
  return `${values === -1 ? kept : kept.slice(0, values)} [cut]`;
}
const text = z.string().transform(cutText).optional();
const number = z.number().optional();

const FRAME = z.object({
  filename: text,
  abs_path: text,
  function: text,
  module: text,
  lineno: number,
  colno: number,
  in_app: z.boolean().optional(),
});

const EXCEPTION = z.object({
  type: text,
  value: text,
  mechanism: z.object({ type: text, handled: z.boolean().optional() }).optional(),
  stacktrace: z.object({ frames: z.array(FRAME).optional() }).optional(),
});

const BREADCRUMB = z.object({
  timestamp: number,
  type: text,
  category: text,
  level: text,
  message: text,
  data: z.object({ url: text, method: text, status_code: number, from: text, to: text }).optional(),
});

const BROWSER_EVENT = z.object({
  event_id: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  timestamp: number,
  platform: text,
  level: text,
  message: text,
  transaction: text,
  request: z
    .object({ url: text, headers: z.record(z.string(), z.string().transform(cutText)).optional() })
    .optional(),
  exception: z.object({ values: z.array(EXCEPTION).optional() }).optional(),
  breadcrumbs: z.array(BREADCRUMB).optional(),
});
export type BrowserEvent = z.infer<typeof BROWSER_EVENT>;

/** The event's allowed fields, or null when it is malformed. Never throws. */
export function parseBrowserEvent(payload: unknown): BrowserEvent | null {
  const parsed = BROWSER_EVENT.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
