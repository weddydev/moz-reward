/**
 * `/.well-known/security.txt` (RFC 9116; P5-07 criterion 12, SECURITY §13). Plain text, one field per line, served in
 * production only. Expires is a fixed date from the committed config (LOW-11), never "now + a year", so a file nobody
 * renews says so instead of looking fresh forever. Not OpenPGP-signed (plan §6 decision 10).
 */

/** The disclosure policy page that `Policy:` points to. */
export const VULNERABILITY_DISCLOSURE_PATH = "/vulnerability-disclosure";

/** A unit test fails this many days before the committed Expires lapses, so it is renewed in time. */
export const SECURITY_TXT_MIN_DAYS_LEFT = 60;

/** `2027-12-01T00:00:00Z`: RFC 3339 in UTC, whole seconds. */
const rfc3339 = (at: Date): string => `${at.toISOString().slice(0, 19)}Z`;

export function securityTxt(input: { contact: string; expires: Date; appUrl: string }): string {
  const origin = input.appUrl.replace(/\/+$/, "");
  return [
    `Contact: ${input.contact}`,
    `Expires: ${rfc3339(input.expires)}`,
    "Preferred-Languages: en",
    `Policy: ${origin}${VULNERABILITY_DISCLOSURE_PATH}`,
    `Canonical: ${origin}/.well-known/security.txt`,
    "",
  ].join("\n");
}
