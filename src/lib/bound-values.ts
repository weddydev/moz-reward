/**
 * Drizzle appends a failed query's bound values to the error message ("Failed query: …\nparams: a,b"); they may
 * span lines and hold anything a user typed. Everything after `params:` is dropped, up to the trailing V8 stack
 * frames when the text is a stack (each `    at …:line:col` line to the end), else to the end of the text. A value
 * that itself starts a line with `    at ` therefore no longer ends the match early (P5-07, FOLLOWUPS L152); a
 * frame-shaped line that isn't followed only by frames is dropped with the values (over-redacting is the safe way).
 * Shared by the log serializer, the worker/relay `redactText` and the Sentry scrubber.
 */
const BOUND_VALUES = /\nparams:[\s\S]*?(?=(?:\n {4}at [^\n]*:\d+:\d+\)?)*$)/g;

export function redactBoundValues(text: string, replacement = "[redacted]"): string {
  return text.replace(BOUND_VALUES, `\nparams: ${replacement}`);
}
