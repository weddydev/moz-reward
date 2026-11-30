import "server-only";
import { newId } from "@/lib/id";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import { renderPasswordAddedEmail } from "@/server/emails/StaffInviteEmail";
import { AppError } from "@/server/errors";
import { checkBreachedPassword } from "@/server/integrations/breach";
import { sendEmail } from "@/server/integrations/email";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  type AcceptStatus,
  acceptInviteRow,
  accountForEmail,
  addInvitePassword,
  createInviteAccount,
  type InvitePreview,
  previewInvite,
  type ShopRole,
} from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { ipLimit, limitOrThrow } from "@/server/security/rate-limit";
import { recordAudit } from "@/server/services/audit";
import { hashPassword } from "./password";
import type { AuthSession } from "./session";

/**
 * The invitee's side of a staff invite (P2-04; design check 30 Nov in the P2-04 brief). Nothing here has a shop
 * scope: the token (held in an HttpOnly cookie, invite-cookie.ts) is the only key, and every step re-checks the
 * invite in the moz_invite definers. Accepting inserts the team row, which ends every session of the account
 * (0006), so the dashboard is reached only by signing in with the password and the authenticator.
 *
 * Account cases by the invite's address:
 * - no account → name + password create one (address verified by the token);
 * - a customer account (no password) → only from a fresh (≤ 15 min) session of that same customer, i.e. they
 *   proved the address by email link or Google just now (design check HIGH 3), and a notice email goes out;
 * - an account with a password (staff elsewhere) → sign in with password + authenticator, then join;
 * - an admin account → refused, the same answer as any unusable invite.
 */

const SCOPE = authScope("staff invite: the invitee's side (preview, account, enrolment, accept)");

/** The scope the invite page's public actions authorise to (they touch no tenant data themselves). */
export const INVITEE_SCOPE = SCOPE;

/** Per-IP allowance for every invitee step (fail closed: it guards account creation). */
export const INVITE_PAGE_LIMIT = { max: 30, windowSec: 60 } as const;
/** How fresh a customer's own sign-in must be before an invite may give the account a password. */
export const FRESH_CUSTOMER_SESSION_MS = 15 * 60 * 1000;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export const INVITE_MESSAGES = {
  closed: "This invite link no longer works. Ask the shop owner to send a new one.",
  wrongAccount:
    "This invite can't be used with this account. Sign out, then open the link from your email again.",
  verifyEmailFirst: "Sign in with an email link first, so we know this address is yours.",
  passwordLength: `Use between ${String(PASSWORD_MIN)} and ${String(PASSWORD_MAX)} characters.`,
  breached: "This password has appeared in a data breach. Please choose a different one.",
  needsSignIn: "Sign in with your password and authenticator app to accept.",
  noTotp: "Turn on two-step verification first.",
} as const;

export type InviteView = { shopName: string; role: ShopRole; email: string };

export type InvitePageState =
  | { kind: "closed" }
  | ({ kind: "create" } & InviteView)
  | ({ kind: "verify-email" } & InviteView)
  | ({ kind: "set-password"; name: string } & InviteView)
  | ({ kind: "enrol" } & InviteView)
  | ({ kind: "sign-in" } & InviteView)
  | ({ kind: "join" } & InviteView)
  | ({ kind: "other-account"; signedInAs: string } & InviteView);

async function limitIp(ip: string): Promise<void> {
  const check = ipLimit("staff-invite", ip, INVITE_PAGE_LIMIT);
  if (check) await limitOrThrow({ ...check, onError: "closed" });
}

async function openInvite(token: string): Promise<{ hash: string; preview: InvitePreview }> {
  if (!isInviteTokenShaped(token)) throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  const hash = inviteTokenHash(token);
  const preview = await previewInvite(SCOPE, hash);
  if (preview.status !== "open" || !preview.email || !preview.shopName || !preview.role) {
    throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  }
  return { hash, preview };
}

const viewOf = (p: InvitePreview): InviteView => ({
  shopName: p.shopName ?? "",
  role: p.role ?? "staff",
  email: p.email ?? "",
});

const sameUser = (session: AuthSession | null, userId: string): boolean =>
  session?.user.id === userId;

const freshCustomerSession = (session: AuthSession, now: number): boolean =>
  now - new Date(session.session.createdAt).getTime() <= FRESH_CUSTOMER_SESSION_MS;

/** What the invite page shows for a held token and the current session. Changes nothing. */
export async function readInvitePage(input: {
  token: string | null;
  session: AuthSession | null;
  ip: string;
  now?: number;
}): Promise<InvitePageState> {
  await limitIp(input.ip);
  if (!input.token || !isInviteTokenShaped(input.token)) return { kind: "closed" };
  const preview = await previewInvite(SCOPE, inviteTokenHash(input.token));
  if (preview.status !== "open" || !preview.email) return { kind: "closed" };
  const view = viewOf(preview);
  const account = await accountForEmail(SCOPE, preview.email);
  if (account?.isAdmin) return { kind: "closed" };
  const { session } = input;
  if (session && (!account || !sameUser(session, account.userId))) {
    return { kind: "other-account", signedInAs: session.user.email, ...view };
  }
  if (!account) return { kind: "create", ...view };
  if (!account.hasPassword) {
    return session && freshCustomerSession(session, input.now ?? Date.now())
      ? { kind: "set-password", name: session.user.name, ...view }
      : { kind: "verify-email", ...view };
  }
  if (!session) return { kind: "sign-in", ...view };
  if (session.session.mfaVerified === true) return { kind: "join", ...view };
  return session.user.twoFactorEnabled ? { kind: "join", ...view } : { kind: "enrol", ...view };
}

function checkPassword(password: string): void {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    throw new AppError("VALIDATION", INVITE_MESSAGES.passwordLength, {
      password: [INVITE_MESSAGES.passwordLength],
    });
  }
}

/**
 * Creates the account (or gives the signed-in customer a password). The browser then signs in with it: a
 * password-only session, which may do nothing but enrol the authenticator under this invite (mfa.ts + C-07 gate).
 */
export async function startInviteAccount(input: {
  token: string;
  name: string;
  password: string;
  session: AuthSession | null;
  ip: string;
  now?: number;
}): Promise<{ next: "sign-in"; email: string }> {
  await limitIp(input.ip);
  const { hash, preview } = await openInvite(input.token);
  const email = preview.email ?? "";
  checkPassword(input.password);
  const account = await accountForEmail(SCOPE, email);
  if (account?.isAdmin || account?.hasPassword) {
    throw new AppError("FORBIDDEN", INVITE_MESSAGES.wrongAccount);
  }
  if (account) {
    const session = input.session;
    if (
      !session ||
      !sameUser(session, account.userId) ||
      !freshCustomerSession(session, input.now ?? Date.now())
    ) {
      throw new AppError("REAUTH_REQUIRED", INVITE_MESSAGES.verifyEmailFirst);
    }
  } else if (input.session) {
    throw new AppError("FORBIDDEN", INVITE_MESSAGES.wrongAccount);
  }
  if ((await checkBreachedPassword(input.password)).breached) {
    throw new AppError("VALIDATION", INVITE_MESSAGES.breached, {
      password: [INVITE_MESSAGES.breached],
    });
  }
  const passwordHash = await hashPassword(input.password);
  const name = input.name.trim();
  try {
    if (account) {
      await addInvitePassword(SCOPE, {
        userId: account.userId,
        name,
        passwordHash,
        tokenHash: hash,
        inviteId: preview.inviteId ?? "",
        ip: input.ip,
      });
    } else {
      await createInviteAccount(SCOPE, {
        userId: newId(),
        email,
        name,
        passwordHash,
        tokenHash: hash,
        inviteId: preview.inviteId ?? "",
        ip: input.ip,
      });
    }
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "invite account not created",
    );
    throw new AppError("CONFLICT", INVITE_MESSAGES.closed);
  }
  if (account) void notifyPasswordAdded(email, preview.shopName ?? "the shop");
  // The browser signs in next with the password it just sent (the HTTP endpoint, with its lockout and limits),
  // then enrols its authenticator under this invite.
  return { next: "sign-in", email };
}

async function notifyPasswordAdded(email: string, shopName: string): Promise<void> {
  try {
    await sendEmail({
      kind: "password-added",
      to: email,
      ...(await renderPasswordAddedEmail(shopName)),
    });
  } catch (err) {
    log().error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "password-added notice not sent",
    );
  }
}

export const ACCEPT_MESSAGES: Partial<Record<AcceptStatus, string>> = {
  wrong_account: INVITE_MESSAGES.wrongAccount,
  needs_sign_in: INVITE_MESSAGES.needsSignIn,
  no_totp: INVITE_MESSAGES.noTotp,
};

/**
 * Joins the shop. The definer re-checks everything under the invite's lock; the audit row is written in the same
 * transaction (design check MEDIUM 7). On success every session of the account has ended (0006).
 */
export async function acceptStaffInvite(input: {
  token: string;
  session: AuthSession | null;
  ip: string;
}): Promise<{ status: "accepted" | "already_member"; shopId: string }> {
  await limitIp(input.ip);
  if (!input.session) throw new AppError("UNAUTHENTICATED", INVITE_MESSAGES.needsSignIn);
  if (!isInviteTokenShaped(input.token)) throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  const session = input.session;
  const result = await transaction(SCOPE, async (tx) => {
    const r = await acceptInviteRow(
      SCOPE,
      {
        tokenHash: inviteTokenHash(input.token),
        userId: session.user.id,
        sessionId: session.session.id,
        mfa: session.session.mfaVerified === true,
        staffId: newId(),
      },
      tx,
    );
    if (r.status === "accepted") {
      await recordAudit(tx, {
        actorId: session.user.id,
        actorRole: "invitee",
        action: "staff.invite_accepted",
        entity: "staff_invite",
        entityId: r.inviteId,
        meta: {
          shopId: r.shopId,
          role: r.role,
          viaEnrolment: session.session.mfaVerified !== true,
        },
        ip: input.ip,
      });
    }
    return r;
  });
  if ((result.status === "accepted" || result.status === "already_member") && result.shopId) {
    return { status: result.status, shopId: result.shopId };
  }
  const message = ACCEPT_MESSAGES[result.status] ?? INVITE_MESSAGES.closed;
  if (result.status === "needs_sign_in") throw new AppError("REAUTH_REQUIRED", message);
  if (result.status === "no_totp") throw new AppError("MFA_REQUIRED", message);
  if (result.status === "wrong_account") throw new AppError("FORBIDDEN", message);
  throw new AppError("NOT_FOUND", message);
}
