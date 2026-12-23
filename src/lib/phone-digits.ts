/** 5 as the phone fields take it (DI-02): ASCII, the two Arabic-Indic forms and full-width. */
const STARTS_WITH_5 = /^[5\u0665\u06F5\uFF15]/;

/**
 * Whether a run of digits (any script, separators allowed) is as long as a phone number: 10 or more digits, or the 9 of
 * a Saudi mobile written without its 0 (they all start with 5). Shorter runs are dates, amounts and counts. Shared by
 * the Sentry scrubber and the worker's `redactText`; hiding too much is the safe way.
 */
export function isPhoneLength(run: string): boolean {
  const digits = run.match(/\p{Nd}/gu) ?? [];
  return digits.length >= 10 || (digits.length === 9 && STARTS_WITH_5.test(digits.join("")));
}
