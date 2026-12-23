/** 5 as the phone fields take it (DI-02): ASCII, the two Arabic-Indic forms and full-width. */
const STARTS_WITH_5 = /^[5\u0665\u06F5\uFF15]/;

/**
 * Whether a run of digits (any script, separators allowed) is as long as a phone number: 10 or more digits, or the 9 of
 * a Saudi mobile written without its 0 (they all start with 5). Shorter runs are dates, amounts and counts.
 */
function isPhoneLength(run: string): boolean {
  const digits = run.match(/\p{Nd}/gu) ?? [];
  return digits.length >= 10 || (digits.length === 9 && STARTS_WITH_5.test(digits.join("")));
}

/**
 * Digits of any script (DI-02: the phone fields take Arabic-Indic and full-width ones) with spaces, dots, brackets or
 * any dash between them; `SLASHED` allows slashes too.
 */
const RUN = /[+\uFF0B]?\(?\p{Nd}[\p{Nd}\s().\-\u2010-\u2015\u2212\uFF0D]{7,}\p{Nd}/gu;
const SLASHED = /[+\uFF0B]?\(?\p{Nd}[\p{Nd}\s()./\-\u2010-\u2015\u2212\uFF0D]{7,}\p{Nd}/gu;
/** 23/12/2026 or 2026/12/23. */
const SLASH_DATE =
  /(?<!\d)(?:(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2])\/\d{4}|\d{4}\/(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01]))(?!\d)/;

/**
 * Replaces every phone-long run of digits. A run with a slashed date in it is read piece by piece between its slashes,
 * so the date (and its time) stays readable and a number beside it still goes. Shared by the Sentry scrubber and the
 * worker's `redactText`; hiding too much is the safe way.
 */
export function maskPhoneNumbers(text: string, mask: string): string {
  const masked = (run: string): string => (isPhoneLength(run) ? mask : run);
  return text.replace(SLASHED, (run) =>
    SLASH_DATE.test(run) ? run.replace(RUN, masked) : masked(run),
  );
}
