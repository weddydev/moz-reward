import { z } from "zod";

/**
 * Platform broadcasts' text and draft rules (P4-09; PRODUCT §16; plan docs/plans/p4-09.md §2 decision 7, §10 MUST 7).
 * Shared by the composer (live counters and errors), the actions' input and the service, which re-parses every draft:
 * the service is the wall, the database's CHECKs (migration 0132) the second one.
 *
 * Plain text only: NFC, control and bidi/format characters removed (the zero-width joiner stays so emoji hold
 * together), trimmed; the title is one line, the body keeps its line breaks. No link-like text at all (`linkLike`):
 * a broadcast reaches every shop team's lock screen, so a hijacked admin account can't use it to send people anywhere.
 */

export const BROADCAST_TEXT = {
  title: 60,
  body: 300,
  showDaysMin: 1,
  showDaysMax: 14,
  showDaysDefault: 7,
  /** How far ahead a broadcast may be scheduled (as announcements, `ANNOUNCEMENT_MAX_AHEAD_DAYS`). */
  maxAheadDays: 30,
  /** At most this many broadcasts wait to send at once (plan §4, security design check SHOULD 11). */
  maxScheduled: 5,
  /** Characters of the body's first line a push shows (decision 7). */
  pushBody: 120,
} as const;

export const BROADCAST_MESSAGES = {
  titleMissing: "Add a title.",
  bodyMissing: "Add a message.",
  tooLong: (max: number): string => `Use ${String(max)} characters or fewer.`,
  link: "Links, web addresses, emails and phone numbers can't be included.",
  showDays: `Show the banner for ${String(BROADCAST_TEXT.showDaysMin)} to ${String(BROADCAST_TEXT.showDaysMax)} days.`,
  tooMany: `There are already ${String(BROADCAST_TEXT.maxScheduled)} broadcasts waiting to send. Cancel one, or wait until one has sent.`,
  stepUp: "Please confirm it's you with your authenticator app first.",
  notFound: "We couldn't find that broadcast.",
  alreadySent: "This broadcast is already sending or sent, so it can't be cancelled.",
  alreadyCancelled: "This broadcast was already cancelled.",
  lockScreens: "Shown on lock screens",
} as const;

/** Control and format characters (bidi overrides and isolates, zero-width marks), except `\n` and the ZWJ. */
const UNSAFE = /(?![\n\u200D])[\p{Cc}\p{Cf}]/gu;

/**
 * One-line labels (P4-C close, P4-09 security review L1/L3: review chips, marketplace categories, banner template
 * names): any control or format character, line breaks included, except the ZWJ. Refused, not stripped, since the
 * admin sees the field error and fixes the text.
 */
const HIDDEN_IN_LABEL = /(?!\u200D)[\p{Cc}\p{Cf}]/u;
export const hasHiddenChar = (text: string): boolean => HIDDEN_IN_LABEL.test(text);

const codePoints = (s: string): number => Array.from(s).length;

/** The body as stored: NFC, `\r\n` → `\n`, tabs → spaces, control and bidi characters out, trimmed. */
export function plainBroadcastBody(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(UNSAFE, "")
    .trim();
}

/** The title as stored: the body's rules, on one line (line breaks become single spaces). */
export function plainBroadcastTitle(text: string): string {
  return plainBroadcastBody(text).replace(/\s*\n\s*/g, " ");
}

const LETTER_OR_DIGIT = String.raw`[\p{L}\p{N}]`;
const LABEL = String.raw`${LETTER_OR_DIGIT}(?:[\p{L}\p{N}-]*${LETTER_OR_DIGIT})?`;
const LINK_PATTERNS: readonly RegExp[] = [
  // A scheme or "www." anywhere.
  /[a-z][a-z0-9+.-]*:\/\//iu,
  /(?:^|[^\p{L}\p{N}])www\./iu,
  // An email address.
  /[^\s@]+@[^\s@]+\.[^\s@]+/u,
  // A domain: labels joined by dots ending in a top-level part of 2+ letters (`moz.co.uk`, `example.shop`). "e.g.",
  // "i.e." and "a.m." don't match (one-letter parts), nor "£5.50".
  new RegExp(
    String.raw`(?:^|[^\p{L}\p{N}-])${LABEL}(?:\.${LABEL})*\.\p{L}{2,}(?![\p{L}\p{N}])`,
    "iu",
  ),
  // A phone number: 7 or more digits, maybe with a leading +, spaces, dashes or brackets between them.
  /\+?\d(?:[\s()-]*\d){6,}/u,
];

/**
 * Does the text hold a link, web address, email address or phone number (decision 7, MUST 7)? Checked on the NFKC
 * form with zero-width joiners removed, so full-width or joined look-alikes ("ｗｗｗ．") are caught too.
 */
export function linkLike(text: string): boolean {
  const folded = text.normalize("NFKC").replace(/\u200D/g, "");
  return LINK_PATTERNS.some((re) => re.test(folded));
}

/** Plain text of 1..max characters with no link-like text: the parsed value is the stored text. */
const broadcastText = (max: number, missing: string, plain: (s: string) => string) =>
  z
    .string()
    .max(max * 4, BROADCAST_MESSAGES.tooLong(max))
    .transform(plain)
    .pipe(
      z
        .string()
        .min(1, missing)
        .refine((s) => codePoints(s) <= max, BROADCAST_MESSAGES.tooLong(max))
        .refine((s) => !linkLike(s), BROADCAST_MESSAGES.link),
    );

export const broadcastWhen = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("now") }).strict(),
  z
    .object({
      kind: z.literal("at"),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
      time: z.string().regex(/^\d{2}:\d{2}$/, "Pick a time."),
    })
    .strict(),
]);
export type BroadcastWhen = z.infer<typeof broadcastWhen>;

/** A composed broadcast: title, body, when (now, or a UK date and time) and the banner's days. */
export const broadcastDraft = z
  .object({
    title: broadcastText(
      BROADCAST_TEXT.title,
      BROADCAST_MESSAGES.titleMissing,
      plainBroadcastTitle,
    ),
    body: broadcastText(BROADCAST_TEXT.body, BROADCAST_MESSAGES.bodyMissing, plainBroadcastBody),
    when: broadcastWhen,
    showDays: z
      .number(BROADCAST_MESSAGES.showDays)
      .int(BROADCAST_MESSAGES.showDays)
      .min(BROADCAST_TEXT.showDaysMin, BROADCAST_MESSAGES.showDays)
      .max(BROADCAST_TEXT.showDaysMax, BROADCAST_MESSAGES.showDays),
  })
  .strict();
export type BroadcastDraftInput = z.input<typeof broadcastDraft>;
export type BroadcastDraft = z.output<typeof broadcastDraft>;

/**
 * The draft's canonical form for the step-up binding (decision 10, SHOULD 8): `[title, body, when, showDays]` over
 * the normalised values, `when` = `"now"` or `{ day, time }`. Hashed with sha-256 on the server (`broadcastHash`).
 */
export const canonicalBroadcast = (d: BroadcastDraft): string =>
  JSON.stringify([
    d.title,
    d.body,
    d.when.kind === "now" ? "now" : { day: d.when.day, time: d.when.time },
    d.showDays,
  ]);

/** The first line of the body, cut to the push length (a lock screen shows one short paragraph). */
export function broadcastPushBody(body: string): string {
  const first = (body.split("\n").find((l) => l.trim() !== "") ?? body).trim();
  const parts = Array.from(new Intl.Segmenter("en-GB", { granularity: "grapheme" }).segment(first));
  return parts.length <= BROADCAST_TEXT.pushBody
    ? first
    : `${parts
        .slice(0, BROADCAST_TEXT.pushBody - 1)
        .map((p) => p.segment)
        .join("")}…`;
}
