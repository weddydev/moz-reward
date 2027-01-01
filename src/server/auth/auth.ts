import "server-only";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";
import { magicLink, testUtils, twoFactor } from "better-auth/plugins";
import { BREAK_GLASS_SEALED_MESSAGE, BREAK_GLASS_SEALED_PATHS } from "@/lib/break-glass";
import {
  BLOCKED_SIGN_IN_MESSAGE,
  DELETING_SIGN_IN_MESSAGE,
  NOT_INVITED_SIGN_IN_MESSAGE,
  SIGN_IN_REFUSAL_CODES,
} from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import {
  PASSKEY_NAME_MAX,
  PASSKEY_REGISTRATION_INVALID_MESSAGE,
  PASSKEY_STEP_UP_MESSAGE,
  BREAK_GLASS_PASSKEY_MESSAGE,
} from "@/lib/passkeys";
import { confirmPageUrl } from "@/lib/sign-in-link";
import { INVITE_RECENT_RESET } from "@/lib/staff-invite";
import { TURNSTILE_HEADER } from "@/lib/turnstile";
import {
  ADMIN_SESSION_MAX_MS,
  BREAK_GLASS_SESSION_MAX_MS,
  STAFF_SESSION_MAX_MS,
} from "@/server/authz/policies";
import { authScope } from "@/server/authz/scope";
import { dbAs } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { env } from "@/server/env";
import { checkBreachedPassword } from "@/server/integrations/breach";
import { log } from "@/server/log";
import { activeShopCookie } from "@/server/portal/active-shop";
import { deleteSessionByToken } from "@/server/repos/sessions";
import { clientIp } from "@/server/security/request";
import { addressAllowed, noteSiteAccessRefusal } from "@/server/security/site-access";
import { recordAudit } from "@/server/services/audit";
import { accountSignInBlock } from "./account-state";
import {
  ADMIN_IP_DENIED_REASON,
  adminIpDenied,
  auditAdminSessionDenied,
  offList,
  offListAdminSession,
  offListAdminSignIn,
  unmatchablePassword,
} from "./admin-ip";
import { breakGlassMethod, recordBreakGlassSignIn } from "./break-glass";
import { authCookieOptions } from "./cookies";
import { scheduleSignInSignal } from "./device-signal";
import { inviteTokenFromCookieHeader } from "./invite-cookie";
import {
  enrolmentHeld,
  enrolmentInvite,
  type PendingEnrolment,
  pendingEnrolment,
  recordInviteEnrolment,
  takeBackEnrolment,
} from "./invite-enrolment";
import { betterAuthIpOptions } from "./ip";
import { betterAuthLogger } from "./logger";
import { checkMagicLinkRequest, deliverMagicLink } from "./magic-link";
import {
  PASSKEY_REGISTRATION_PATHS,
  PRIVILEGED_FORBIDDEN_PATHS,
  isMfaSessionPath,
  sessionIsMfaVerified,
  isPrivilegedAlwaysPath,
  privilegedRequestAllowed,
  privilegedSessionAllowed,
} from "./mfa";
import { withOnePasskeyPerCredential } from "./passkey-registration";
import { passkeyPluginOptions } from "./passkey-rp";
import {
  PASSKEY_SIGN_IN_PATH,
  assertedCredentialId,
  passkeyOwner,
  passkeyRefused,
  passkeySignInOutcome,
} from "./passkey-sign-in";
import { hashPassword, verifyPassword } from "./password";
import {
  isBreakGlassUser,
  isPrivilegedUser,
  privilegedKind,
  privilegedSessionMaxMs,
  sessionPastRoleLimit,
} from "./privileged";
import { reviewAccessOpen } from "./review-access";
import { REVIEW_SELLER_ID, REVIEW_SESSION_MAX_MS, REVIEW_USER_ID } from "./review-account";
import { REVIEW_SIGN_IN_PATH, reviewSignIn } from "./review-sign-in";
import { DISABLED_PATHS } from "./routes";
import {
  hasConfirmedFactor,
  passwordChangeBlocked,
  sessionStillAllowed,
  sessionWall,
} from "./second-factor-wall";
import { googleProviderOptions, socialSignUpAllowed } from "./social";
import {
  type AttemptOutcome,
  beginPasskeySignIn,
  beginSecondFactor,
  beginStaffLogin,
  finishPasskeySignIn,
  finishSecondFactor,
  finishStaffLogin,
  type GuardFailure,
} from "./staff-login";
import { SYNTHETIC_USER_ID } from "./synthetic-account";
import { ENROL_PATHS, TWO_FACTOR_OPTIONS } from "./two-factor-options";
import type { Reservation } from "./attempt-guard";

/**
 * Second-factor endpoints: limited per IP, and per user when the user is known before the check (TOTP and
 * backup codes, via the session or the two_factor cookie; SECURITY §2). Passkey sign-in has its own guard
 * (`beginPasskeySignIn`): nobody has proved anything yet when it names a credential.
 */
const SECOND_FACTOR_PATHS = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
/** Sign-out runs before any user scope exists, as `moz_auth`, like the library's own session queries. */
const SIGN_OUT = authScope("identity: end the session named by the signed cookie (sign-out)");
/** The two-factor plugin's pending-sign-in cookie (better-auth/plugins/two-factor/constant). */
const TWO_FACTOR_COOKIE = "two_factor";

/**
 * Attempts reserved by the `before` hook, settled by the `after` hook of the same request (P0-19). Keyed by
 * the Request object, which both hooks share; a request that never reaches `after` is garbage-collected and
 * its reservation simply stays counted (fail safe).
 */
type PendingAttempt =
  | {
      kind: "password";
      email: string;
      ip: string;
      reservation: Reservation;
      deniedBy?: string | undefined;
    }
  | {
      kind: "second-factor";
      userId: string;
      ip: string;
      reservation: Reservation;
      deniedBy?: string | undefined;
    }
  | {
      kind: "passkey";
      /** The credential's owner; null for a credential nobody has. */
      userId: string | null;
      ip: string;
      reservation: Reservation;
      deniedBy?: string | undefined;
    };
const pendingAttempts = new WeakMap<Request, PendingAttempt>();

/** Enrolment verifies the before hook let through under an invite: the after hook records them (C-07). */
const pendingEnrolments = new WeakMap<Request, PendingEnrolment>();
/** The session a passkey registration runs in, kept from the before hook to the after hook (P5-14). */
const passkeySessions = new WeakMap<Request, string>();

const PASSKEY_NOT_KEPT_MESSAGE =
  "You've been signed out, so the passkey wasn't added. Sign in again.";

const PASSKEY_NOT_CHECKED_MESSAGE =
  "Something went wrong, so the passkey wasn't added. Please try again in a moment.";

const ENROL_REFUSED = "Open the link from your email again to set up two-step verification.";

/** P5-14 rule 4: an active team member without a second factor, in a browser that doesn't hold their own link. */
const TWO_STEP_LINK_NEEDED = {
  code: "TWO_STEP_LINK_NEEDED",
  message: "Open the link in your two-step verification email on this device, then sign in.",
} as const;

/** 401 = wrong credential; any other error = the credential was not judged; no error = correct. */
function attemptOutcome(returned: unknown): AttemptOutcome {
  if (returned instanceof APIError) return returned.statusCode === 401 ? "failed" : "aborted";
  return "succeeded";
}

function guardError(failure: GuardFailure): APIError {
  const status =
    failure.status === 429
      ? "TOO_MANY_REQUESTS"
      : failure.status === 503
        ? "SERVICE_UNAVAILABLE"
        : "BAD_REQUEST";
  return new APIError(
    status,
    { code: failure.code, message: failure.message },
    failure.retryAfterSec ? { "Retry-After": String(failure.retryAfterSec) } : {},
  );
}

/** Endpoints that set a password, and the body field carrying it (breached-password check). */
const PASSWORD_SET_PATHS: Record<string, "password" | "newPassword"> = {
  "/sign-up/email": "password",
  "/change-password": "newPassword",
  "/reset-password": "newPassword",
};

/** The request headers a database hook runs under, or null (server-side calls without a request). */
function hookHeaders(
  ctx: { request?: Request | undefined; headers?: Headers | undefined } | null | undefined,
): Headers | null {
  return ctx?.request?.headers ?? ctx?.headers ?? null;
}

const bodyEmail = (body: unknown): string => {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" ? email : "";
};

/** Why an /update-user body is refused, or null. Only `name` (1–80 characters after trimming) is accepted. */
export function updateUserProblem(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return "Nothing to update.";
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "name") return "Only your name can be changed here.";
  const { name } = body as { name: unknown };
  if (typeof name !== "string") return "Enter your name.";
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80)
    return "Use between 1 and 80 characters for your name.";
  return null;
}

export const SESSION_MAX_AGE = {
  customer: 60 * 60 * 24 * 30, // 30 days
  staff: 60 * 60 * 12, // 12 h (enforced in server/authz)
  admin: 60 * 60 * 2, // 2 h (enforced in server/authz)
} as const;

/**
 * Built on first use, not at import: `next build` imports this module while collecting route config, and the
 * production image is built without runtime secrets (P0-14). The server env is still validated at boot
 * (src/instrumentation.ts), so a bad config fails at startup, not on the first request.
 */
/** The session's `passkey-add` grant, used up (P5-07 HIGH-3); "unavailable" when Redis can't say. */
async function passkeyAddGranted(
  userId: string,
  sessionId: string,
): Promise<boolean | "unavailable"> {
  try {
    // Loaded on use: step-up.ts reads this module's instance (the same reason as rememberSignInStep below).
    const { consumeStepUp } = await import("./step-up");
    return await consumeStepUp({
      sessionId,
      userId,
      passkeyTarget: `add:${userId}`,
      purpose: "passkey-add",
    });
  } catch {
    return "unavailable";
  }
}

function createAuth() {
  const e = env();
  /** Better Auth test utilities exist only in the test environment (never local/staging/production). */
  const isTest = e.APP_ENV === "test";
  return betterAuth({
    appName: "Moz Rewards",
    // P0-13 (C-03): the library's logs go through pino (redaction, JSON); its errors to Sentry.
    logger: betterAuthLogger(),
    baseURL: e.APP_URL,
    secret: e.AUTH_SECRET,
    trustedOrigins: [e.APP_URL],
    // OAuth state/callback failures land on our sign-in page (it shows the Google message), not the library's
    // bare /error page, which is blocked (routes.ts).
    onAPIError: { errorURL: `${e.APP_URL}/sign-in` },
    // Second layer behind the route allowlist (src/server/auth/routes.ts): unused endpoints answer 404.
    disabledPaths: [...DISABLED_PATHS],
    database: withOnePasskeyPerCredential(
      drizzleAdapter(dbAs("auth"), { provider: "pg", schema, usePlural: true }),
    ),
    advanced: {
      database: { generateId: () => newId() },
      ...authCookieOptions(e.APP_URL),
      ipAddress: betterAuthIpOptions(e.TRUSTED_PROXY),
      // Explicit (SECURITY §14): left out, the library switches both checks off under NODE_ENV=test or TEST, so the
      // tests would run without the checks production has.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    // Better Auth's built-in limiter is off: it is in-memory per process, production-only, and keyed by its own
    // IP reading. SECURITY §6 limits are ours, in Redis: sign-in links (magic-link.ts), staff password and second
    // factor (staff-login.ts), actions (actionTemplate). Without this, staging allowed 5 link requests/min per
    // IP across all users (P0-B QA). Every other Better Auth endpoint needs a session (and the staff gate).
    rateLimit: { enabled: false },
    session: {
      expiresIn: SESSION_MAX_AGE.customer,
      updateAge: 60 * 60 * 24,
      // Adding a passkey needs a session no older than this, on top of our step-up (the library's default, explicit).
      freshAge: 60 * 60 * 24,
      // Every request reads the session row, so a sign-out or a revoked session ends at once (the default, explicit).
      cookieCache: { enabled: false },
      additionalFields: {
        // true only when the session was created by a 2FA (TOTP/backup code) or passkey verification.
        mfaVerified: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    // One user per verified email: Google and magic link resolve to the same user. Implicit linking needs the
    // provider's email_verified *and* a verified local user; no provider is trusted to skip that (DECISIONS).
    // Linking Google never copies its profile over the account's (explicit, SECURITY §14; grants: 0151).
    account: {
      accountLinking: { enabled: true, trustedProviders: [], updateUserInfoOnLink: false },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            if (!socialSignUpAllowed({ path: ctx?.path, emailVerified: user.emailVerified })) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Please use a Google account with a verified email address, or sign in by email.",
              });
            }
            // W3: while the site is private only a listed address gets a new account (email link and Google alike).
            if (!addressAllowed(user.email)) {
              noteSiteAccessRefusal("account");
              throw new APIError("FORBIDDEN", {
                code: SIGN_IN_REFUSAL_CODES.notInvited,
                message: NOT_INVITED_SIGN_IN_MESSAGE,
              });
            }
            return { data: user };
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            // W7 (C-327, A2): the review account's session comes from its own endpoint only, while the switch is on;
            // its seller never gets one. No email link, Google sign-in or later path can reach either.
            if (
              session.userId === REVIEW_SELLER_ID ||
              (session.userId === REVIEW_USER_ID &&
                (ctx?.path !== REVIEW_SIGN_IN_PATH || !(await reviewAccessOpen())))
            ) {
              throw new APIError("FORBIDDEN", { message: "This account can't sign in here." });
            }
            // P2-13: a blocked or erased account gets no session at all (plan §3); P5-01: nor one being deleted.
            const signInBlock = await accountSignInBlock(session.userId);
            if (signInBlock) {
              // The code reaches the sign-in page after a Google sign-in (L123); the email link reads the message.
              throw new APIError("FORBIDDEN", {
                code: SIGN_IN_REFUSAL_CODES[signInBlock === "deleting" ? "deleting" : "blocked"],
                message:
                  signInBlock === "deleting" ? DELETING_SIGN_IN_MESSAGE : BLOCKED_SIGN_IN_MESSAGE,
              });
            }
            // Staff/admins: password + second factor only. Email links, Google and anything else are refused
            // even if a link was issued before the account became staff (audit security #1).
            if (
              !privilegedSessionAllowed(ctx?.path, { testEnv: isTest }) &&
              (await isPrivilegedUser(session.userId))
            ) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Staff and admin accounts sign in with a password and two-step verification.",
              });
            }
            // C-24: no admin session from outside the admin IP allowlist (covers passkey sign-in).
            const offListAdmin = await offListAdminSession(session.userId, hookHeaders(ctx));
            if (offListAdmin) {
              adminIpDenied(session.userId, offListAdmin.ip, "session");
              await auditAdminSessionDenied(session.userId, offListAdmin.ip);
              // Step E2 (E review LOW-5): the failed code step carries why (the break-glass alert names it).
              const attempt = ctx?.request ? pendingAttempts.get(ctx.request) : undefined;
              if (attempt && attempt.kind !== "password") attempt.deniedBy = ADMIN_IP_DENIED_REASON;
              throw new APIError("UNAUTHORIZED", { message: "Invalid email or password" });
            }
            // P5-14 rule 4: after a two-step reset the password alone opens nothing (second-factor-wall.ts).
            const wall = await sessionWall(session.userId, hookHeaders(ctx), {
              trusted: isTest && !ctx?.request,
            });
            if (wall === "refused") throw new APIError("FORBIDDEN", TWO_STEP_LINK_NEEDED);
            // A code counts only in the sign-in challenge (no session yet); a passkey counts over any session,
            // e.g. a stale one (C-16). Rules and why: `sessionIsMfaVerified` (audit security #5).
            const hasSession =
              isMfaSessionPath(ctx?.path) && ctx ? (await getSessionFromCtx(ctx)) !== null : false;
            const mfaVerified = wall === "open" && sessionIsMfaVerified(ctx?.path, hasSession);
            // P5-07 (plan row 7, MED-9): a break-glass sign-in (every path, passkey included) writes its audit row
            // and critical alert in one transaction before the session exists; if that fails, no session.
            if (mfaVerified && (await isBreakGlassUser(session.userId))) {
              try {
                await recordBreakGlassSignIn({
                  userId: session.userId,
                  ip: session.ipAddress || null,
                  method: breakGlassMethod(ctx?.path),
                });
              } catch (err) {
                log().error({ err }, "break-glass sign-in alert not written: sign-in refused");
                throw new APIError("SERVICE_UNAVAILABLE", {
                  message: "Please try again in a moment.",
                });
              }
            }
            return { data: { ...session, mfaVerified } };
          },
          // SECURITY §12: staff/admin sign-ins are audit-logged. Only the MFA-verified session is a sign-in;
          // the password step alone is not (failures are throttled and counted in staff-login.ts).
          after: async (session, ctx) => {
            // P5-14: a two-step reset may have committed while this session was being inserted: asked again, now that
            // the row is there, before anything treats it as a sign-in.
            const allowed = await sessionStillAllowed(
              { id: session.id, userId: session.userId, mfaVerified: session.mfaVerified === true },
              hookHeaders(ctx),
              { trusted: isTest && !ctx?.request },
            );
            if (!allowed) throw new APIError("FORBIDDEN", TWO_STEP_LINK_NEEDED);
            // P4-08 (C-102): a hashed device signal for the fraud rules, recorded after the response and bounded,
            // so it never delays or fails the sign-in (S5). Staff/admins only from the MFA-verified session.
            scheduleSignInSignal(session.userId, hookHeaders(ctx), {
              mfaVerified: session.mfaVerified === true,
            });
            if (session.mfaVerified !== true) return;
            const kind = await privilegedKind(session.userId);
            if (!kind) return;
            await recordAudit(dbAs("auth"), {
              actorId: session.userId,
              actorRole: kind,
              action: "auth.sign_in",
              entity: "session",
              entityId: session.id,
              ip: session.ipAddress || null,
            });
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // P5-14: the library's sign-out swallows a session it couldn't find or delete, clears the cookie and answers
        // success, leaving a session that a copy of the cookie still opens. So the session goes here first; when it
        // can't, a 503 before any cookie is cleared. No cookie, or one we didn't sign: the library's answer, as before.
        if (ctx.path === "/sign-out") {
          const token = await ctx.getSignedCookie(
            ctx.context.authCookies.sessionToken.name,
            ctx.context.secret,
          );
          if (!token) return;
          try {
            await deleteSessionByToken(SIGN_OUT, token);
          } catch (err) {
            ctx.context.logger.error("sign-out: session not deleted", err);
            throw new APIError("SERVICE_UNAVAILABLE", { message: "Please try again in a moment." });
          }
          return;
        }
        // P5-12 security review M1: the synthetic checks' 15-minute limit holds on Better Auth's own endpoints too
        // (else /get-session would serve it and move its expiry to 30 days, KI-329). Sign-out stays open. HTTP only:
        // in-process reads go through sessionFromHeaders, which applies the same limit and answers null. Inside the 15
        // minutes it may read its session and nothing else (LOW 3: no profile change; actionTemplate refuses actions).
        if (ctx.request) {
          const current = await getSessionFromCtx(ctx);
          if (
            current?.user.id === SYNTHETIC_USER_ID &&
            (ctx.path !== "/get-session" ||
              (await sessionPastRoleLimit(current.user.id, new Date(current.session.createdAt))))
          ) {
            throw new APIError("FORBIDDEN", { message: "This session has ended." });
          }
          // W7 (A4): the same for the review account (2 h, and the switch). It may also sign in again.
          if (
            current?.user.id === REVIEW_USER_ID &&
            ctx.path !== REVIEW_SIGN_IN_PATH &&
            (ctx.path !== "/get-session" ||
              (await sessionPastRoleLimit(current.user.id, new Date(current.session.createdAt))))
          ) {
            throw new APIError("FORBIDDEN", { message: "This session has ended." });
          }
        }
        // Staff/admin sessions: Better Auth's own account endpoints obey the same MFA and role-age rules as our
        // actions (audit security #8). Customers and signed-out callers are not affected.
        if (!isPrivilegedAlwaysPath(ctx.path)) {
          const current = await getSessionFromCtx(ctx);
          const kind = current ? await privilegedKind(current.user.id) : null;
          if (
            current &&
            kind &&
            !privilegedRequestAllowed({
              path: ctx.path,
              mfaVerified: current.session.mfaVerified === true,
              sessionAgeMs: Date.now() - new Date(current.session.createdAt).getTime(),
              maxAgeMs:
                kind === "staff"
                  ? STAFF_SESSION_MAX_MS
                  : (await isBreakGlassUser(current.user.id))
                    ? BREAK_GLASS_SESSION_MAX_MS
                    : ADMIN_SESSION_MAX_MS,
            })
          ) {
            throw new APIError("FORBIDDEN", {
              message: "For your security, please sign in again with two-step verification.",
            });
          }
          // C-24: a signed-in admin from outside the allowlist can't use the account endpoints either.
          const off = current && kind === "admin" ? offList(ctx.request?.headers ?? null) : null;
          if (current && off) {
            adminIpDenied(current.user.id, off.ip, "account");
            throw new APIError("FORBIDDEN", { message: "You don't have access to this." });
          }
        }
        // P5-07 step E2 (MED-2): the sealed break-glass owner can't change its own password, factor or address.
        if (BREAK_GLASS_SEALED_PATHS.has(ctx.path)) {
          const current = await getSessionFromCtx(ctx);
          if (current && (await isBreakGlassUser(current.user.id))) {
            throw new APIError("FORBIDDEN", { message: BREAK_GLASS_SEALED_MESSAGE });
          }
        }
        // P5-14 rule 4: a team member whose second factor was reset sets it up again before anything else.
        if (ctx.path === "/change-password" && (ctx.request || !isTest)) {
          const current = await getSessionFromCtx(ctx);
          if (current && (await passwordChangeBlocked(current.user.id))) {
            throw new APIError("FORBIDDEN", { message: ENROL_REFUSED });
          }
        }
        if (ctx.path === "/update-user") {
          // Only a display name may change here (P0-19): bounded, no other field (email, image, roles…).
          const problem = updateUserProblem(ctx.body);
          if (problem) throw new APIError("BAD_REQUEST", { message: problem });
        }
        if (ctx.path === "/sign-in/magic-link" && ctx.request) {
          // Browser requests only: server code calling auth.api directly is trusted (SECURITY §6 limits).
          const body = ctx.body as { email?: unknown } | undefined;
          const check = await checkMagicLinkRequest({
            email: typeof body?.email === "string" ? body.email : "",
            ip: clientIp(ctx.request.headers),
            turnstileToken: ctx.request.headers.get(TURNSTILE_HEADER),
          });
          if (!check.ok) {
            throw new APIError(
              check.status === 429
                ? "TOO_MANY_REQUESTS"
                : check.status === 503
                  ? "SERVICE_UNAVAILABLE"
                  : "BAD_REQUEST",
              { message: check.message },
              check.status === 503 ? { "Retry-After": "60" } : {},
            );
          }
          return;
        }
        if (ctx.path === "/sign-in/email" && ctx.request) {
          // Staff/admin password sign-in (customers have no passwords): per-IP limit, per account + IP backoff,
          // Turnstile once the account is past its failure limit (staff-login.ts).
          const email = bodyEmail(ctx.body);
          const ip = clientIp(ctx.request.headers);
          const guard = await beginStaffLogin({
            email,
            ip,
            turnstileToken: ctx.request.headers.get(TURNSTILE_HEADER),
          });
          if (!guard.ok) throw guardError(guard);
          // C-24: an admin email from outside the allowlist fails exactly like a wrong password.
          const offListAdmin = await offListAdminSignIn(email, ctx.request.headers);
          if (guard.reservation) {
            pendingAttempts.set(ctx.request, {
              kind: "password",
              email,
              ip,
              reservation: guard.reservation,
              deniedBy: offListAdmin ? ADMIN_IP_DENIED_REASON : undefined,
            });
          }
          if (offListAdmin) {
            adminIpDenied(offListAdmin.userId, offListAdmin.ip, "password");
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            return { context: { body: { ...body, password: unmatchablePassword() } } };
          }
          return;
        }
        const passwordField = Object.hasOwn(PASSWORD_SET_PATHS, ctx.path)
          ? PASSWORD_SET_PATHS[ctx.path]
          : undefined;
        if (passwordField) {
          // Own k-anonymity check with a timeout that fails open (the library plugin had no timeout and failed closed).
          const value = (ctx.body as Record<string, unknown> | undefined)?.[passwordField];
          if (typeof value === "string" && (await checkBreachedPassword(value)).breached) {
            throw new APIError("BAD_REQUEST", {
              message:
                "This password has appeared in a data breach. Please choose a different one.",
            });
          }
          return;
        }
        if (ENROL_PATHS.has(ctx.path) && ctx.request) {
          // C-07 (design check MEDIUM 6): on a session that hasn't passed a second factor, enabling one, or a verify
          // that would finish enrolling one, needs an open invite for this account held by this browser. A verify
          // with no session is a sign-in challenge and is not affected; server-side calls (no request) are trusted.
          const current = await getSessionFromCtx(ctx);
          const enrolling =
            current !== null &&
            current.session.mfaVerified !== true &&
            (ctx.path === "/two-factor/enable" ||
              current.user.twoFactorEnabled !== true ||
              // The flag without a proven factor (an enrolment cut off half-way) is still an enrolment.
              !(await hasConfirmedFactor(current.user.id)));
          if (current && enrolling) {
            const token = inviteTokenFromCookieHeader(ctx.request.headers.get("cookie"));
            const held = await enrolmentInvite(token, current.user);
            if (!held || !token) {
              const waits = await enrolmentHeld(current.user.id);
              throw new APIError("FORBIDDEN", {
                message: waits ? INVITE_RECENT_RESET : ENROL_REFUSED,
              });
            }
            if (ctx.path !== "/two-factor/enable") {
              const pending = await pendingEnrolment(token, held, current.session);
              // P5-14: under a `reenrol` an enrolment must be one that can be taken back.
              if (!pending) throw new APIError("FORBIDDEN", { message: ENROL_REFUSED });
              pendingEnrolments.set(ctx.request, pending);
            }
          }
        }
        if (ctx.path === PASSKEY_SIGN_IN_PATH && ctx.request) {
          const credentialId = assertedCredentialId(ctx.body);
          if (!credentialId) throw passkeyRefused();
          const ip = clientIp(ctx.request.headers);
          const userId = await passkeyOwner(credentialId);
          const guard = await beginPasskeySignIn({ credentialId, userId, ip });
          if (!guard.ok) throw guardError(guard);
          if (guard.reservation) {
            pendingAttempts.set(ctx.request, {
              kind: "passkey",
              userId,
              ip,
              reservation: guard.reservation,
            });
          }
          return;
        }
        if (SECOND_FACTOR_PATHS.has(ctx.path) && ctx.request) {
          const ip = clientIp(ctx.request.headers);
          // The user being verified: the session's (enrolment) or the pending sign-in's (two_factor cookie, the
          // same signed identifier the plugin itself reads). Unknown → per-IP limit only.
          let userId = (await getSessionFromCtx(ctx))?.user.id ?? null;
          if (!userId) {
            const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
            const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
            const pending = identifier
              ? await ctx.context.internalAdapter.findVerificationValue(identifier)
              : null;
            userId = pending && pending.expiresAt > new Date() ? pending.value : null;
          }
          const guard = await beginSecondFactor({ ip, userId });
          if (!guard.ok) throw guardError(guard);
          if (guard.reservation && userId) {
            pendingAttempts.set(ctx.request, {
              kind: "second-factor",
              userId,
              ip,
              reservation: guard.reservation,
            });
          }
          return;
        }
        if (PRIVILEGED_FORBIDDEN_PATHS.has(ctx.path)) {
          const current = await getSessionFromCtx(ctx);
          if (current && (await isPrivilegedUser(current.user.id))) {
            throw new APIError("FORBIDDEN", {
              message: "Two-step verification is required for staff and admin accounts.",
            });
          }
          return;
        }
        if (!PASSKEY_REGISTRATION_PATHS.has(ctx.path)) return;
        // A passkey is a second factor, so only a session that already passed MFA may add one (audit security #1).
        const current = await getSessionFromCtx(ctx);
        if (!current?.session.mfaVerified) {
          throw new APIError("FORBIDDEN", {
            message: "Turn on two-step verification before adding a passkey.",
          });
        }
        // P5-07 (plan row 7; D2 review LOW 6): the sealed break-glass owner signs in with its password and code only;
        // its credentials change only through the break-glass CLI.
        if (await isBreakGlassUser(current.user.id)) {
          throw new APIError("FORBIDDEN", { message: BREAK_GLASS_PASSKEY_MESSAGE });
        }
        // SECURITY §4 length limits (the plugin's `name` is unbounded) and no second session from a registration
        // (security review D2 LOW-1): refused before the plugin reads anything.
        const name =
          ctx.path === "/passkey/verify-registration"
            ? (ctx.body as { name?: unknown } | undefined)?.name
            : (ctx.query as { name?: unknown } | undefined)?.name;
        const createSession = (ctx.body as { createSession?: unknown } | undefined)?.createSession;
        if (
          (name !== undefined && (typeof name !== "string" || name.length > PASSKEY_NAME_MAX)) ||
          createSession !== undefined
        ) {
          throw new APIError("BAD_REQUEST", { message: PASSKEY_REGISTRATION_INVALID_MESSAGE });
        }
        // P5-07 (design check HIGH-3): adding a passkey needs a fresh step-up (TOTP or an existing passkey), used up
        // when the ceremony starts; verify-registration needs the challenge only this call issues.
        if (ctx.path === "/passkey/generate-register-options") {
          const granted = await passkeyAddGranted(current.user.id, current.session.id);
          if (granted === "unavailable") {
            throw new APIError("SERVICE_UNAVAILABLE", {
              message: "Please try again in a moment.",
            });
          }
          if (!granted) {
            throw new APIError("FORBIDDEN", { message: PASSKEY_STEP_UP_MESSAGE });
          }
        } else if (ctx.request) {
          passkeySessions.set(ctx.request, current.session.id);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // P0-12: the shop portal's active-shop choice goes with the session.
        if (ctx.path === "/sign-out") {
          const shop = activeShopCookie(env().APP_URL);
          ctx.setCookie(shop.name, "", { ...shop.options, maxAge: 0 });
        }
        // Settle the attempt the `before` hook reserved first (none when it refused the request itself), so
        // nothing below can leave it unsettled.
        const pending = ctx.request ? pendingAttempts.get(ctx.request) : undefined;
        if (pending && ctx.request) {
          pendingAttempts.delete(ctx.request);
          // Wrong email or password, or wrong code: 401. A correct password also "succeeds" when it only leads
          // on to the second factor.
          const outcome = attemptOutcome(ctx.context.returned);
          if (pending.kind === "password") await finishStaffLogin({ ...pending, outcome });
          else if (pending.kind === "passkey") {
            const judged = passkeySignInOutcome(ctx.context.returned);
            await finishPasskeySignIn({ ...pending, outcome: judged });
          } else {
            await finishSecondFactor({ ...pending, outcome });
            // The code that just signed in can't be replayed for a step-up (P2-03 review LOW, P2-04).
            const code = (ctx.body as { code?: unknown } | undefined)?.code;
            if (
              outcome === "succeeded" &&
              ctx.path === "/two-factor/verify-totp" &&
              typeof code === "string"
            ) {
              const { rememberSignInStep } = await import("./step-up");
              await rememberSignInStep(pending.userId, code);
            }
          }
        }
        // P5-07 (HIGH-3): a new passkey writes its audit row and the account's email (one transaction).
        if (
          ctx.path === "/passkey/verify-registration" &&
          ctx.request &&
          !(ctx.context.returned instanceof APIError)
        ) {
          const added = ctx.context.returned as { id?: unknown; userId?: unknown } | undefined;
          if (added && typeof added.userId === "string") {
            const { dropNewPasskey, keepNewPasskey, recordPasskeyAdded } =
              await import("./passkeys");
            const passkeyId = typeof added.id === "string" ? added.id : null;
            // P5-14: a two-step reset may have ended this session while the passkey was being stored.
            let kept: boolean;
            try {
              kept = await keepNewPasskey({
                userId: added.userId,
                passkeyId,
                sessionId: passkeySessions.get(ctx.request) ?? null,
              });
            } catch (err) {
              const ids = { userId: added.userId, passkeyId };
              log().error({ err, ...ids }, "new passkey not checked against a two-step reset");
              try {
                if (passkeyId) await dropNewPasskey({ userId: added.userId, passkeyId });
              } catch (dropErr) {
                // A person has to put this right: RUNBOOK §63 (the passkey would count as a second factor).
                log().error({ err: dropErr, ...ids }, "new passkey neither checked nor removed");
              }
              throw new APIError("SERVICE_UNAVAILABLE", { message: PASSKEY_NOT_CHECKED_MESSAGE });
            }
            if (!kept) throw new APIError("FORBIDDEN", { message: PASSKEY_NOT_KEPT_MESSAGE });
            try {
              await recordPasskeyAdded({
                userId: added.userId,
                passkeyId,
                ip: clientIp(ctx.request.headers),
              });
            } catch (err) {
              log().error({ err }, "passkey added: audit row and email not written");
            }
          }
        }
        // C-07: a successful enrolment under an invite is remembered with the session it created (design check Q1),
        // so the invitee can accept from that session without signing in twice. Only on success.
        const enrolment = ctx.request ? pendingEnrolments.get(ctx.request) : undefined;
        if (enrolment && ctx.request) {
          pendingEnrolments.delete(ctx.request);
          const { returned, newSession } = ctx.context;
          const sessionId =
            returned instanceof APIError ? null : (newSession?.session.id ?? enrolment.sessionId);
          let recorded = false;
          if (sessionId) {
            try {
              recorded = await recordInviteEnrolment(enrolment.token, enrolment.userId, sessionId);
            } catch (err) {
              // Not fatal under a `join`: the invitee can still accept after signing in with password + code.
              log().error({ err }, "invite enrolment not recorded");
            }
          }
          // P5-14: under a `reenrol` it is. The link was revoked, ran out or was replaced by another reset meanwhile,
          // so no factor, flag or session of this enrolment stays. A wrong code (401) changed nothing.
          const wrongCode = returned instanceof APIError && returned.statusCode === 401;
          if (enrolment.reenrol && !recorded && !wrongCode) {
            try {
              await takeBackEnrolment(enrolment, sessionId);
            } catch (err) {
              // The one state a person has to put right: RUNBOOK §63 (reset the account again).
              log().error(
                { err, userId: enrolment.userId, inviteId: enrolment.reenrol.inviteId },
                "two-step enrolment neither recorded nor taken back",
              );
            }
            if (sessionId) {
              deleteSessionCookie(ctx);
              throw new APIError("FORBIDDEN", { message: ENROL_REFUSED });
            }
          }
        }
        // SECURITY §2/§5: a staff/admin session cookie lives no longer than the role's absolute limit (12 h /
        // 2 h from sign-in); the library would give every cookie the customer's 30 days. Covers sign-in, the
        // second factor and refreshes; a session already past its limit gets an expired cookie. A
        // "don't remember me" cookie stays a browser-session cookie (no Max-Age added).
        const issued = ctx.context.newSession;
        if (!issued) return;
        try {
          // W7: the review account's too (a refresh would give its cookie the customer's 30 days, KI-329).
          const limitMs =
            issued.user.id === REVIEW_USER_ID
              ? REVIEW_SESSION_MAX_MS
              : await privilegedSessionMaxMs(issued.user.id);
          if (limitMs === null) return;
          const createdMs = new Date(issued.session.createdAt).getTime();
          const leftSec = Math.floor((createdMs + limitMs - Date.now()) / 1000);
          if (leftSec <= 0) {
            deleteSessionCookie(ctx);
            return;
          }
          const dontRemember = await ctx.getSignedCookie(
            ctx.context.authCookies.dontRememberToken.name,
            ctx.context.secret,
          );
          if (!dontRemember) await setSessionCookie(ctx, issued, undefined, { maxAge: leftSec });
        } catch (err) {
          // The app still enforces the role limit on every request (sessionFromHeaders): log, don't fail sign-in.
          log().error({ err }, "staff session cookie lifetime not applied");
        }
      }),
    },
    emailAndPassword: {
      // Staff/admin only. Public sign-up is disabled: staff accounts are created from invites.
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    socialProviders:
      e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
        ? {
            google: googleProviderOptions({
              clientId: e.GOOGLE_CLIENT_ID,
              clientSecret: e.GOOGLE_CLIENT_SECRET,
            }),
          }
        : {},
    plugins: [
      magicLink({
        expiresIn: 60 * 15,
        // Only a hash is stored: a database leak can't be turned into sign-ins (SECURITY §2).
        storeToken: "hashed",
        // Delivery (incl. the staff/admin refusal) happens after the response: same answer, same timing.
        // The email links to our confirm page, never to the library's GET verify (mail scanners, P0-19 AC3).
        sendMagicLink: ({ email, url }) => {
          deliverMagicLink(email, confirmPageUrl(url, e.APP_URL));
        },
      }),
      twoFactor({
        ...TWO_FACTOR_OPTIONS,
        accountLockout: { ...TWO_FACTOR_OPTIONS.accountLockout },
        backupCodeOptions: { ...TWO_FACTOR_OPTIONS.backupCodeOptions },
      }),
      passkey(passkeyPluginOptions()),
      reviewSignIn,
      ...(isTest ? [testUtils()] : []),
      nextCookies(), // must stay last
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;

/** The process's Better Auth instance, created on first use. */
export const getAuth = (): Auth => (instance ??= createAuth());

/**
 * Integration tests only (APP_ENV=test): forget the instance, so the next `getAuth()` builds one on the pools the
 * process has now (a test that runs code with another process kind's pools, P5-12 KI-272).
 */
export function resetAuthForTests(): void {
  if (env().APP_ENV !== "test") throw new Error("resetAuthForTests() is only available in tests");
  instance = undefined;
}
