import "server-only";
import { z } from "zod";

/**
 * What a browser error report may hold when it leaves our server (P5-14 security review): the event is rebuilt from
 * these fields and everything else is dropped (contexts, extra, frame variables, source lines, mechanism data, any
 * field a new SDK adds). A named field of the wrong type makes the whole event malformed. Texts and addresses are
 * scrubbed after this (`scrubEvent`); environment, release and tags are the server's own (tunnel.ts).
 */
const text = z.string().optional();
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
  request: z.object({ url: text, headers: z.record(z.string(), z.string()).optional() }).optional(),
  exception: z.object({ values: z.array(EXCEPTION).optional() }).optional(),
  breadcrumbs: z.array(BREADCRUMB).optional(),
});
export type BrowserEvent = z.infer<typeof BROWSER_EVENT>;

/** The event's allowed fields, or null when it is malformed. Never throws. */
export function parseBrowserEvent(payload: unknown): BrowserEvent | null {
  const parsed = BROWSER_EVENT.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
