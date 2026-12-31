import { normaliseMemberId } from "@/lib/code-format";

/**
 * Pure rules for the admin's customer tools (P2-13, PRODUCT §16–17; plan `docs/phases/P2-13-plan.md`). The
 * services apply them inside one transaction and the database enforces the same transitions (guard triggers), so
 * these say what is allowed and give the message; they never decide alone.
 */

/** What a blocked (or erased) account sees when it tries to sign in: no session is created (plan §3). */
export const BLOCKED_SIGN_IN_MESSAGE =
  "This account is blocked. Contact Moz Rewards support for help.";
/** P5-01 (plan §2 [4]): the account's own deletion is under way; it can't be signed in to again. */
export const DELETING_SIGN_IN_MESSAGE =
  "Your account is being deleted, so you can't sign in to it. This usually takes a few minutes.";
/** W3: production is private for now and this address isn't on the list; the person has proved the address is theirs. */
export const NOT_INVITED_SIGN_IN_MESSAGE =
  "Moz Rewards is open by invitation for now, and this email address isn't on the list yet.";
/** The sign-in page after any other failed Google sign-in (our `errorCallbackURL` or a library OAuth code). */
export const GOOGLE_SIGN_IN_FAILED_MESSAGE =
  "Google sign-in didn't finish. Please try again, or use an email link.";

/**
 * The codes the session-create (and, `notInvited`, the account-create) hook puts on its refusal (FOLLOWUPS L123, P5-01). On a Google sign-in better-auth
 * appends `error=<code>` to our `errorCallbackURL`, so the sign-in page can say why; the email link compares the
 * message (`link-confirm.ts`).
 */
export const SIGN_IN_REFUSAL_CODES = {
  blocked: "ACCOUNT_BLOCKED",
  deleting: "ACCOUNT_DELETING",
  notInvited: "NOT_INVITED",
} as const;

/**
 * The sign-in page's error from its query: our own message per known code, else the generic Google one; null when
 * there is no `error`. The library's `error_description` is never shown (anyone can put text in a URL).
 */
export function signInErrorMessage(params: URLSearchParams): string | null {
  const codes = params.getAll("error");
  if (codes.length === 0) return null;
  if (codes.includes(SIGN_IN_REFUSAL_CODES.deleting)) return DELETING_SIGN_IN_MESSAGE;
  if (codes.includes(SIGN_IN_REFUSAL_CODES.blocked)) return BLOCKED_SIGN_IN_MESSAGE;
  if (codes.includes(SIGN_IN_REFUSAL_CODES.notInvited)) return NOT_INVITED_SIGN_IN_MESSAGE;
  return GOOGLE_SIGN_IN_FAILED_MESSAGE;
}

/** Longest email we accept anywhere (RFC 5321 path limit). */
const MAX_EMAIL = 254;
/** The fewest characters a name search takes (the server counts them again without accents). */
export const CUSTOMER_NAME_MIN = 2;
const NAME_MAX = 80;

export type CustomerSearch =
  | { kind: "email"; email: string }
  | { kind: "phone"; phone: string }
  /** A 6-character code; `name` is set when the same text could also be a name ("Shabaz"), so both are searched. */
  | { kind: "member"; memberId: string; name: string | null }
  | { kind: "name"; name: string }
  | { kind: "invalid" };

/**
 * What the admin typed in the one Customers search box. Phone numbers are only recognised here (the server parses
 * them and looks them up by blind index); the query itself is never logged or audited (its kind, the result count
 * and the returned user ids are).
 */
export function customerSearchKind(input: string): CustomerSearch {
  const text = input.trim();
  if (text.length < CUSTOMER_NAME_MIN || text.length > MAX_EMAIL) return { kind: "invalid" };
  if (text.includes("@")) {
    const email = text.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      ? { kind: "email", email }
      : { kind: "invalid" };
  }
  if (text.length > NAME_MAX) return { kind: "invalid" };
  if (/^[+0][\d\s()-]+$/.test(text)) return { kind: "phone", phone: text };
  const memberId = normaliseMemberId(text);
  if (memberId)
    return { kind: "member", memberId, name: /^[\p{L}' -]+$/u.test(text) ? text : null };
  return { kind: "name", name: text };
}

/**
 * When a data request (export or deletion) is due: one calendar month after it was made (UK GDPR Art 12(3)),
 * on the same day of the month, or the month's last day when that day doesn't exist (31 Jan → 28/29 Feb), and never
 * later than 30 days (IC-4: Saudi Arabia's limit; one rule for everyone). The database's guard sets it (0167).
 */
export function dataRequestDueAt(requestedAt: Date): Date {
  const due = new Date(requestedAt.getTime());
  const day = due.getUTCDate();
  due.setUTCDate(1);
  due.setUTCMonth(due.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() + 1, 0)).getUTCDate();
  due.setUTCDate(Math.min(day, lastDay));
  return new Date(Math.min(due.getTime(), requestedAt.getTime() + 30 * 86_400_000));
}

/** The change of login email waits this long after the second admin approves (PRODUCT §16). */
export const RECOVERY_HOLD_MS = 72 * 3_600_000;

export type RecoveryStatus = "open" | "approved" | "cancelled" | "completed" | "failed";
export type RecoveryView = { status: RecoveryStatus; openedBy: string; holdUntil: Date | null };
export type RecoveryAction = "approve" | "cancel" | "complete";

/** Why `action` can't be applied to the recovery request now, or null when it can. `actor` is null for the job. */
export function recoveryProblem(
  action: RecoveryAction,
  r: RecoveryView,
  actor: string | null,
  now: Date,
): string | null {
  const finished = r.status === "completed" || r.status === "failed";
  switch (action) {
    case "approve":
      if (r.status === "approved") return "This request is already approved.";
      if (r.status === "cancelled") return "This request was cancelled.";
      if (finished) return "This request is already finished.";
      if (actor === r.openedBy) return "A different admin must approve this request.";
      return null;
    case "cancel":
      if (finished) return "This request is already finished.";
      if (r.status === "cancelled") return "This request was cancelled.";
      return null;
    case "complete":
      if (r.status !== "approved") return "This request is not approved.";
      if (!r.holdUntil || r.holdUntil.getTime() > now.getTime())
        return "The 72-hour hold hasn't ended.";
      return null;
  }
}

/** The public recovery pages (P2-13 step G); their links carry `<id>.<token>` in the fragment. */
export const RECOVERY_CONFIRM_PATH = "/account/recovery/confirm";
export const RECOVERY_CANCEL_PATH = "/account/recovery/cancel";

/** The new address's confirm link works this long after the request was opened (plan §4). */
export const RECOVERY_CONFIRM_MS = 72 * 3_600_000;

/** What an admin, a notice or a finished row shows of an address: its first character and its domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}
