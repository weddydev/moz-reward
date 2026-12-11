/**
 * Reveal a seller's number (P4-03; PRODUCT §13; SECURITY §6; plan `docs/phases/P4-03-plan.md` §3, §9 MUST 1/2,
 * SHOULD 1/4). Shared by the route (`POST /api/market/reveal`) and the listing page's seller card: the limits, the
 * words, and how the database's refusals are answered. The number itself only ever travels in the route's answer.
 */

export const REVEAL_PATH = "/api/market/reveal";
/** The Turnstile widget's `action` for a reveal; the server refuses a token issued for any other action. */
export const REVEAL_TURNSTILE_ACTION = "reveal";

export const REVEAL_LIMITS = {
  /** Distinct listings per buyer per London day (the brief; the definer counts again). */
  perDay: 20,
  /** Reveals that need no security check each day: from the 6th a valid Turnstile token is required. */
  turnstileAfter: 5,
  /** Distinct listings revealed from one client IP per London day (§9 SHOULD 1). */
  ipPerDay: 60,
  /** Per buyer, fails closed (plan D7). */
  burst: { max: 10, windowSec: 60 },
  /** Per client IP, fails closed (plan D7). */
  ipHour: { max: 100, windowSec: 3600 },
} as const;

/** The shared "unknown" client IP bucket gets this fraction (SECURITY §6, as `UNKNOWN_IP_DIVISOR`). */
const UNKNOWN_IP_DIVISOR = 4;

/** The per-IP daily cap for `clientIp()`'s answer: 0 = none ("local": no trusted proxy, local/test only). */
export function revealIpDayMax(ip: string): number {
  if (ip === "local") return 0;
  if (ip === "unknown") return Math.max(1, Math.floor(REVEAL_LIMITS.ipPerDay / UNKNOWN_IP_DIVISOR));
  return REVEAL_LIMITS.ipPerDay;
}

export const REVEAL_MESSAGES = {
  adult: "Please confirm you're 18 or over to contact sellers.",
  forbidden: "You can't reveal numbers from this account.",
  gone: "This listing is no longer available.",
  own: "This is your listing.",
  ended: "This listing has ended.",
  hidden: "The seller has hidden their number.",
  daily: `You can reveal ${String(REVEAL_LIMITS.perDay)} numbers a day. Please try again tomorrow.`,
  ipDaily:
    "Too many numbers have been revealed from this connection today. Please try again tomorrow.",
  check: "Please complete the security check to reveal this number.",
  checkFailed: "The security check didn't work. Please try it again.",
  checkDown: "We couldn't run the security check. Please try again in a minute.",
  retry: "We couldn't show the number just now. Please try again in a minute.",
} as const;

/** What the seller card does next: open the age sheet, show the check, or show the matching state. */
export type RevealReason =
  "ADULT_REQUIRED" | "TURNSTILE_REQUIRED" | "OWN" | "ENDED" | "HIDDEN" | "DAILY_LIMIT";

/** `listing_reveal`'s answers (migration 0126); only `ok` carries the sealed number. */
export type RevealOutcome =
  "ok" | "forbidden" | "adult_required" | "not_found" | "own" | "ended" | "hidden" | "limit";

export type RevealRefusal = {
  code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "RATE_LIMITED";
  reason?: RevealReason;
  message: string;
};

/** A refusal from the definer as the route answers it. `ok` (or anything unknown) is a programming error. */
export function revealRefusal(outcome: Exclude<RevealOutcome, "ok">): RevealRefusal {
  switch (outcome) {
    case "adult_required":
      return { code: "FORBIDDEN", reason: "ADULT_REQUIRED", message: REVEAL_MESSAGES.adult };
    case "forbidden":
      return { code: "FORBIDDEN", message: REVEAL_MESSAGES.forbidden };
    case "not_found":
      return { code: "NOT_FOUND", message: REVEAL_MESSAGES.gone };
    case "own":
      return { code: "CONFLICT", reason: "OWN", message: REVEAL_MESSAGES.own };
    case "ended":
      return { code: "CONFLICT", reason: "ENDED", message: REVEAL_MESSAGES.ended };
    case "hidden":
      return { code: "CONFLICT", reason: "HIDDEN", message: REVEAL_MESSAGES.hidden };
    case "limit":
      return { code: "RATE_LIMITED", reason: "DAILY_LIMIT", message: REVEAL_MESSAGES.daily };
    default:
      throw new Error(`unexpected reveal outcome: ${String(outcome)}`);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where a visitor goes to sign in, and back to the listing after (§9 SHOULD 4): built only from a validated listing
 * id; anything else goes back to the Market.
 */
export function revealSignInPath(listingId: string): string {
  const back = UUID.test(listingId) ? `/market/${listingId.toLowerCase()}` : "/market";
  return `/sign-in?returnTo=${encodeURIComponent(back)}`;
}

/** The answer to a reveal: the number in E.164 (for the `tel:` link) and as written in the UK. */
export type RevealedNumber = { e164: string; display: string };

/** What the seller card shows after a reveal request (plan §7 "Screens"). */
export type RevealCardState =
  | { kind: "shown"; number: RevealedNumber }
  | { kind: "age" }
  | { kind: "check"; message: string }
  | { kind: "signIn"; href: string }
  | { kind: "hidden" }
  | { kind: "own" }
  | { kind: "ended" }
  | { kind: "gone" }
  | { kind: "limit"; message: string }
  | { kind: "error"; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A sign-in link from the answer, kept to this site's own `/sign-in` (never another origin). */
const sameSiteSignIn = (v: unknown): string => {
  const href = text(v);
  return href?.startsWith("/sign-in") && !href.startsWith("//") ? href : "/sign-in";
};

/**
 * The route's answer (`revealNumberRoute`) as the card's next state. Only a 200 answer with both forms of the
 * number shows one; anything unreadable is a retry line, never a guess.
 */
export function revealAnswer(status: number, body: unknown): RevealCardState {
  const retry: RevealCardState = { kind: "error", message: REVEAL_MESSAGES.retry };
  if (!isRecord(body)) return retry;
  if (status === 200) {
    const data = body.data;
    if (!isRecord(data)) return retry;
    const e164 = text(data.e164);
    const display = text(data.display);
    return e164 && display ? { kind: "shown", number: { e164, display } } : retry;
  }
  const error = isRecord(body.error) ? body.error : {};
  const message = text(error.message);
  if (status === 401 || error.code === "UNAUTHENTICATED")
    return { kind: "signIn", href: sameSiteSignIn(body.signIn) };
  switch (error.reason) {
    case "ADULT_REQUIRED":
      return { kind: "age" };
    case "TURNSTILE_REQUIRED":
      return { kind: "check", message: message ?? REVEAL_MESSAGES.check };
    case "HIDDEN":
      return { kind: "hidden" };
    case "OWN":
      return { kind: "own" };
    case "ENDED":
      return { kind: "ended" };
    case "DAILY_LIMIT":
      return { kind: "limit", message: message ?? REVEAL_MESSAGES.daily };
    default:
      break;
  }
  if (error.code === "NOT_FOUND") return { kind: "gone" };
  return message ? { kind: "error", message } : retry;
}
