import { redactBoundValues } from "./bound-values";
import { outsideUuids } from "./outside-uuids";
import { maskPhoneNumbers } from "./phone-digits";

/**
 * Free text and errors without personal data or secrets, for logs (SECURITY §7). Apart from `src/server/jobs/redact.ts`,
 * which re-exports it, so that the migrate step, which runs without `server-only`, can use it too. Relative imports for
 * the same reason.
 */
/** An id, enum or SQLSTATE: no spaces, no `@`, at most 64 characters. */
export const ID_VALUE = /^[A-Za-z0-9._:-]{1,64}$/;
// Each match starts where a word starts, and a name has a length limit: long text without spaces stays quick.
const EMAIL = /(?<![^\s@])[^\s@]+@[^\s@]+\.[^\s@]+/g;
const BEARER = /\b(Bearer)\s+[^\s)]+/gi;
const QUERY_VALUE = /([?&][^=\s&#]{1,256}=)[^&\s#)]+/g;
const LONG_DIGITS = /\p{Nd}{7,}/gu;
const MAX_STRING = 200;

export const REDACTED = "[redacted]";

export function redactText(text: string): string {
  // P5-07 (L152): Drizzle's bound values first, so a failed query in a worker or relay log keeps no row value.
  const scrubbed = redactBoundValues(text, REDACTED)
    .replace(EMAIL, REDACTED)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(QUERY_VALUE, `$1${REDACTED}`);
  const digitsGone = outsideUuids(scrubbed, (part) =>
    maskPhoneNumbers(part, REDACTED).replace(LONG_DIGITS, REDACTED),
  );
  return digitsGone.length > MAX_STRING ? `${digitsGone.slice(0, MAX_STRING)}…` : digitsGone;
}

/** Drizzle's query errors quote the SQL and its params (ciphertext, phone numbers): only the prefix is kept. */
const FAILED_QUERY = /^Failed query\b[\s\S]*$/;
const MAX_CAUSES = 4;
/** Connection strings and URLs (`postgres://user:pass@localhost/db`) can carry credentials. */
const URL_LIKE = /\b[a-z][a-z0-9+.-]{0,40}:\/\/\S+/gi;
/** Up to the last quote: the value between them may hold quotes itself. */
const QUOTED = /"[\s\S]*"/;

/**
 * One log line for an error in a CLI or job that touches personal data (P1-A batch, security review L3): name,
 * a short code (a pg SQLSTATE like `23514`) and the redacted message of the error and its causes. Never the
 * pg `detail`/`where`/`table` fields or drizzle's params, which can carry row values.
 */
export function errorSummary(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current instanceof Error && !seen.has(current) && parts.length < MAX_CAUSES) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    const shownCode = typeof code === "string" && ID_VALUE.test(code) ? ` ${code}` : "";
    let message = current.message.replace(FAILED_QUERY, "Failed query").replace(URL_LIKE, REDACTED);
    // SQLSTATE class 22 (data exception) quotes the offending value: `invalid input syntax for type …: "x"`.
    if (shownCode.startsWith(" 22")) message = message.replace(QUOTED, `"${REDACTED}"`);
    message = redactText(message);
    parts.push(`${current.name}${shownCode}: ${message}`);
    current = current.cause;
  }
  return parts.length ? parts.join(" ← ") : "non-error thrown";
}
