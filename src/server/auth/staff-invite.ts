import "server-only";
import { after } from "next/server";
import type { AdminInviteKind, AdminTeamRole } from "@/lib/admin-team";
import { newId } from "@/lib/id";
import { PASSWORD_LENGTH_MESSAGE, passwordLengthOk } from "@/lib/password-rules";
import { INVITE_RECENT_RESET, isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { sendTemplate } from "@/server/emails/send";
import { AppError } from "@/server/errors";
import { checkBreachedPassword } from "@/server/integrations/breach";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { type AdminAcceptStatus, acceptAdminInviteRow } from "@/server/repos/admin-team";
import {
  type AcceptStatus,
  acceptInviteRow,
  accountForEmail,
  addInvitePassword,
  createInviteAccount,
  type ShopRole,
} from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { ipLimit, limitOrThrow } from "@/server/security/rate-limit";
import { recordAudit } from "@/server/services/audit";
import { offList } from "./admin-ip";
import { type HeldInvite, inviteUnusableFor, isStaffReenrol, lookupInvite } from "./invite-lookup";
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
 *
 * P2-15 (C-123, design check L4): admin invites share this page, its steps and its token format. A `join` invite works
 * for any account that isn't an active admin (a removed admin re-joins); a re-enrolment invite only for the active
 * admin it names, after a second-factor reset (sign in with the password, enrol, accept).
 */

const SCOPE = authScope("staff invite: the invitee's side (preview, account, enrolment, accept)");

/** The scope the invite page's public actions authorise to (they touch no tenant data themselves). */
export const INVITEE_SCOPE = SCOPE;

/** Per-IP allowance for every invitee step (fail closed: it guards account creation). */
export const INVITE_PAGE_LIMIT = { max: 30, windowSec: 60 } as const;
/** How fresh a customer's own sign-in must be before an invite may give the account a password. */
export const FRESH_CUSTOMER_SESSION_MS = 15 * 60 * 1000;

export const INVITE_MESSAGES = {
  closed:
    "This link no longer works. Ask the person who invited you, or Moz Rewards, for a new one.",
  wrongAccount:
    "This invite can't be used with this account. Sign out, then open the link from your email again.",
  verifyEmailFirst: "Sign in with an email link first, so we know this address is yours.",
  passwordLength: PASSWORD_LENGTH_MESSAGE,
  breached: "This password has appeared in a data breach. Please choose a different one.",
  needsSignIn: "Sign in with your password and authenticator app to accept.",
  noTotp: "Turn on two-step verification first.",
  recentReset: INVITE_RECENT_RESET,
  ipNotAllowed: "Admin invites can only be accepted from an approved network. Ask the admin owner.",
} as const;

/** What the invite page shows: a shop's team (P2-04) or the admin team (P2-15), a `join` or a two-step re-enrolment. */
export type InviteView =
  | {
      team: "shop";
      inviteKind: AdminInviteKind;
      shopName: string;
      role: ShopRole;
      email: string;
    }
  | { team: "admin"; inviteKind: AdminInviteKind; role: AdminTeamRole; email: string };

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

/** The held token's open invite, or NOT_FOUND with the "no longer works" answer. */
async function openInvite(token: string): Promise<HeldInvite & { email: string }> {
  if (!isInviteTokenShaped(token)) throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  const held = await lookupInvite(SCOPE, inviteTokenHash(token));
  if (!held || held.preview.status !== "open" || !held.preview.email || !held.preview.role) {
    throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  }
  if (held.source === "staff" && !held.preview.shopName) {
    throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  }
  return { ...held, email: held.preview.email };
}

function viewOf(held: HeldInvite): InviteView {
  if (held.source === "admin") {
    return {
      team: "admin",
      inviteKind: held.preview.kind ?? "join",
      role: held.preview.role ?? "support",
      email: held.preview.email ?? "",
    };
  }
  return {
    team: "shop",
    inviteKind: held.preview.kind ?? "join",
    shopName: held.preview.shopName ?? "",
    role: held.preview.role ?? "staff",
    email: held.preview.email ?? "",
  };
}

/** The team's name for notices ("A password was set while you were joining …"). */
const teamName = (held: HeldInvite): string =>
  held.source === "admin" ? "the Moz Rewards admin team" : (held.preview.shopName ?? "the shop");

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
  const held = await lookupInvite(SCOPE, inviteTokenHash(input.token));
  if (!held || held.preview.status !== "open" || !held.preview.email) return { kind: "closed" };
  const view = viewOf(held);
  const account = await accountForEmail(SCOPE, held.preview.email);
  if (inviteUnusableFor(held, account)) return { kind: "closed" };
  const { session } = input;
  if (session && (!account || !sameUser(session, account.userId))) {
    return { kind: "other-account", signedInAs: session.user.email, ...view };
  }
  if (!account) return { kind: "create", ...view };
  if (!account.hasPassword) {
    // P5-14: a member's `reenrol` gives no password, so without one it leads nowhere.
    if (isStaffReenrol(held)) return { kind: "closed" };
    return session && freshCustomerSession(session, input.now ?? Date.now())
      ? { kind: "set-password", name: session.user.name, ...view }
      : { kind: "verify-email", ...view };
  }
  if (!session) return { kind: "sign-in", ...view };
  if (session.session.mfaVerified === true) return { kind: "join", ...view };
  return session.user.twoFactorEnabled ? { kind: "join", ...view } : { kind: "enrol", ...view };
}

/** 12 to 128 characters; also for a password chosen with an emailed link (password-reset.ts). */
export function assertPasswordLength(password: string): void {
  if (!passwordLengthOk(password)) {
    throw new AppError("VALIDATION", INVITE_MESSAGES.passwordLength, {
      password: [INVITE_MESSAGES.passwordLength],
    });
  }
}

/**
 * Creates the account (or gives the signed-in customer a password). The browser then signs in with it: a
 * password-only session, which may do nothing but enrol the authenticator under this invite (mfa.ts + C-07 gate).
 * A re-enrolment invite, an admin's or a shop member's, never gives a password (its person already has one).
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
  const held = await openInvite(input.token);
  const { email } = held;
  assertPasswordLength(input.password);
  const account = await accountForEmail(SCOPE, email);
  if (inviteUnusableFor(held, account) || account?.hasPassword || held.preview.kind === "reenrol") {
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
  const team = held.source === "admin" ? "admin" : "shop";
  try {
    if (account) {
      await addInvitePassword(SCOPE, {
        userId: account.userId,
        name,
        passwordHash,
        tokenHash: held.hash,
        inviteId: held.preview.inviteId ?? "",
        ip: input.ip,
        team,
      });
    } else {
      await createInviteAccount(SCOPE, {
        userId: newId(),
        email,
        name,
        passwordHash,
        tokenHash: held.hash,
        inviteId: held.preview.inviteId ?? "",
        ip: input.ip,
        team,
      });
    }
  } catch (err) {
    log().warn(
      { errName: err instanceof Error ? err.name : "unknown" },
      "invite account not created",
    );
    throw new AppError("CONFLICT", INVITE_MESSAGES.closed);
  }
  if (account) {
    const notify = () => notifyPasswordAdded(email, teamName(held));
    try {
      after(notify);
    } catch {
      void notify(); // outside a Next request (scripts)
    }
  }
  // The browser signs in next with the password it just sent (the HTTP endpoint, with its lockout and limits),
  // then enrols its authenticator under this invite.
  return { next: "sign-in", email };
}

async function notifyPasswordAdded(email: string, shopName: string): Promise<void> {
  try {
    await sendTemplate("staff-password-added", email, { shopName });
  } catch (err) {
    log().error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "password-added notice not sent",
    );
  }
}

export const ACCEPT_MESSAGES: Partial<Record<AcceptStatus | AdminAcceptStatus, string>> = {
  wrong_account: INVITE_MESSAGES.wrongAccount,
  needs_sign_in: INVITE_MESSAGES.needsSignIn,
  no_totp: INVITE_MESSAGES.noTotp,
  password_reset: INVITE_MESSAGES.recentReset,
};

export type AcceptResult =
  | {
      team: "shop";
      status: "accepted" | "already_member";
      kind: AdminInviteKind;
      shopId: string;
    }
  | { team: "admin"; status: "accepted" | "already_member"; kind: AdminInviteKind };

function refusal(status: string): never {
  const message =
    status === "ip_not_allowed"
      ? INVITE_MESSAGES.ipNotAllowed
      : (ACCEPT_MESSAGES[status as AcceptStatus] ?? INVITE_MESSAGES.closed);
  if (status === "needs_sign_in") throw new AppError("REAUTH_REQUIRED", message);
  if (status === "no_totp") throw new AppError("MFA_REQUIRED", message);
  if (status === "wrong_account" || status === "ip_not_allowed" || status === "password_reset") {
    throw new AppError("FORBIDDEN", message);
  }
  throw new AppError("NOT_FOUND", message);
}

/**
 * Joins the team the invite is for. The definer re-checks everything under the invite's lock; the audit row is
 * written in the same transaction (design check MEDIUM 7). On a shop or admin `join` every session of the account
 * has ended (0006); on a shop member's `reenrol` too, and nothing on the team changes (P5-14, 0153). An admin invite is accepted only from inside the admin IP allowlist when one is set (C-24, design
 * check L4; `headers` are the request's, null outside one), and every refusal of one is audited (L6).
 */
export async function acceptInvite(input: {
  token: string;
  session: AuthSession | null;
  ip: string;
  headers?: Headers | null;
}): Promise<AcceptResult> {
  await limitIp(input.ip);
  if (!input.session) throw new AppError("UNAUTHENTICATED", INVITE_MESSAGES.needsSignIn);
  if (!isInviteTokenShaped(input.token)) throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  const session = input.session;
  const hash = inviteTokenHash(input.token);
  const held = await lookupInvite(SCOPE, hash);
  if (held?.source === "admin") return acceptAdmin(held, session, input);
  // The kind never changes (guard), so it can be read before the accept takes its lock.
  const reenrol = held !== null && isStaffReenrol(held);
  const result = await transaction(SCOPE, async (tx) => {
    const r = await acceptInviteRow(
      SCOPE,
      {
        tokenHash: hash,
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
        action: reenrol ? "staff.second_factor_reenrolled" : "staff.invite_accepted",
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
    return {
      team: "shop",
      status: result.status,
      kind: reenrol ? "reenrol" : "join",
      shopId: result.shopId,
    };
  }
  return refusal(result.status);
}

/** P2-04's name for the accept; staff and admin invites share it (P2-15). */
export const acceptStaffInvite = acceptInvite;

async function acceptAdmin(
  held: Extract<HeldInvite, { source: "admin" }>,
  session: AuthSession,
  input: { ip: string; headers?: Headers | null },
): Promise<AcceptResult> {
  const refused = (tx: Transaction, status: string): Promise<void> =>
    recordAudit(tx, {
      actorId: session.user.id,
      actorRole: "invitee",
      action: "admin.invite_accept_refused",
      entity: "admin_invite",
      entityId: held.preview.inviteId,
      meta: { status, kind: held.preview.kind },
      ip: input.ip,
    });
  if (offList(input.headers ?? null)) {
    await transaction(SCOPE, (tx) => refused(tx, "ip_not_allowed"));
    return refusal("ip_not_allowed");
  }
  const result = await transaction(SCOPE, async (tx) => {
    const r = await acceptAdminInviteRow(
      SCOPE,
      {
        tokenHash: held.hash,
        userId: session.user.id,
        sessionId: session.session.id,
        mfa: session.session.mfaVerified === true,
      },
      tx,
    );
    if (r.status === "accepted") {
      await recordAudit(tx, {
        actorId: session.user.id,
        actorRole: "invitee",
        action: "admin.invite_accepted",
        entity: "admin_invite",
        entityId: r.inviteId,
        meta: {
          role: r.role,
          kind: r.kind,
          reactivated: r.reactivated,
          viaEnrolment: session.session.mfaVerified !== true,
        },
        ip: input.ip,
      });
    } else if (r.status !== "already_member") {
      await refused(tx, r.status);
    }
    return r;
  });
  if (result.status === "accepted" || result.status === "already_member") {
    return { team: "admin", status: result.status, kind: result.kind ?? "join" };
  }
  return refusal(result.status);
}
