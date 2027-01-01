import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { APIError, createAuthEndpoint, formCsrfMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { REVIEW_SIGN_IN_PATH } from "@/lib/review-access";
import { authScope } from "@/server/authz/scope";
import { dbAs } from "@/server/db/client";
import { deleteReviewSessionsUpTo } from "@/server/repos/sessions";
import { ipLimit, limit } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { recordAudit } from "@/server/services/audit";
import { reviewAccessOpen, reviewCodeHash } from "./review-access";
import { REVIEW_EMAIL, REVIEW_SESSION_MAX_MS, REVIEW_USER_ID } from "./review-account";
import { countReviewFailure } from "./review-switch";
import type { BetterAuthPlugin } from "better-auth";

/**
 * W7 (C-327, `docs/plans/review-account.md` A2): `POST /api/auth/sign-in/review`, the fixed sign-in for Google Play's
 * reviewers. It signs in the one review account and takes no user id. While closed it answers 404; every other refusal
 * is the same 401, so it tells nothing about the code, the email, other accounts or the limit.
 */
export { REVIEW_SIGN_IN_PATH };
export const REVIEW_SIGN_IN_LIMIT = { max: 5, windowSec: 15 * 60 } as const;

const IDENTITY = authScope("identity: the review account's earlier sessions end when it signs in");

type Outcome = "ok" | "wrong_code" | "wrong_email" | "refused" | "off" | "limited" | "unavailable";

const refused = (): APIError =>
  new APIError("UNAUTHORIZED", {
    code: "REVIEW_SIGN_IN_REFUSED",
    message: "That didn't work. Check the email and the code, or wait 15 minutes and try again.",
  });

/** Outcome only: never the code or the typed email (`recordAudit` hashes the IP). */
const note = (outcome: Outcome, ip: string): Promise<void> =>
  recordAudit(dbAs("auth"), {
    actorId: outcome === "ok" ? REVIEW_USER_ID : null,
    actorRole: outcome === "ok" ? "customer" : "system",
    action: "auth.review_sign_in",
    entity: "user",
    entityId: REVIEW_USER_ID,
    meta: { outcome },
    ip,
  });

/** One hit for this address (an IPv6 client's /48 too). Fails closed when Redis is down (A6). */
async function take(
  scope: string,
  ip: string,
  spec: { max: number; windowSec: number },
): Promise<"ok" | "limited" | "unavailable"> {
  const opts = ipLimit(scope, ip, spec);
  if (!opts) return "ok"; // "local": no proxy, local and test only
  const verdict = await limit({ ...opts, onError: "closed" });
  if (verdict.ok) return "ok";
  return verdict.degraded ? "unavailable" : "limited";
}

/** With Redis down nothing counts the tries, so this process writes at most one row a minute about it. */
const UNAVAILABLE_NOTE_MS = 60_000;
let unavailableNotedAt = 0;

/** Blocked tries leave one row per address and window, so a stranger can't fill the audit log. */
async function noteBlocked(verdict: "limited" | "unavailable", ip: string): Promise<void> {
  if (verdict === "limited") {
    const first = await take("review-sign-in-note", ip, { ...REVIEW_SIGN_IN_LIMIT, max: 1 });
    if (first === "ok") await note("limited", ip);
    return;
  }
  const now = Date.now();
  if (now - unavailableNotedAt < UNAVAILABLE_NOTE_MS) return;
  unavailableNotedAt = now;
  await note("unavailable", ip);
}

const text = (body: unknown, field: "email" | "code"): string => {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  return typeof value === "string" ? value.trim() : "";
};

/** The code as it is made: 32 base62 characters. Anything else is refused, also when its hash matches. */
const CODE_SHAPE = /^[A-Za-z0-9]{32}$/;

/** Hashes and compares whatever was typed, before the email is looked at: both mistakes cost the same work. */
function judge(body: unknown): "wrong_code" | "wrong_email" | null {
  const want = reviewCodeHash();
  const code = text(body, "code");
  const same = want !== null && timingSafeEqual(want, createHash("sha256").update(code).digest());
  if (!same || !CODE_SHAPE.test(code)) return "wrong_code";
  return text(body, "email").toLowerCase() === REVIEW_EMAIL ? null : "wrong_email";
}

export const reviewSignIn = {
  id: "review-sign-in" as const,
  endpoints: {
    signInReview: createAuthEndpoint(
      REVIEW_SIGN_IN_PATH,
      { method: "POST", use: [formCsrfMiddleware] },
      async (ctx) => {
        // The library lets a request with neither cookie nor Origin through (non-browser clients): not here.
        const headers = ctx.request?.headers;
        const origin = headers?.get("origin");
        if (!headers || !origin || !ctx.context.isTrustedOrigin(origin))
          throw new APIError("FORBIDDEN", { message: "Invalid origin" });
        const ip = clientIp(headers);

        const open = await reviewAccessOpen();
        const verdict = await take("review-sign-in", ip, REVIEW_SIGN_IN_LIMIT);
        if (!open) {
          if (verdict === "ok") await note("off", ip);
          throw new APIError("NOT_FOUND");
        }
        if (verdict !== "ok") {
          await noteBlocked(verdict, ip);
          throw refused();
        }
        const wrong = judge(ctx.body);
        if (wrong) {
          await note(wrong, ip);
          await countReviewFailure();
          throw refused();
        }

        const { internalAdapter } = ctx.context;
        const user = await internalAdapter.findUserById(REVIEW_USER_ID);
        const session = user
          ? await internalAdapter
              .createSession(
                user.id,
                false,
                { expiresAt: new Date(Date.now() + REVIEW_SESSION_MAX_MS) },
                true,
              )
              .catch((err: unknown) => {
                // The session hook's own refusal: blocked (the emergency stop), or switched off meanwhile.
                if (err instanceof APIError) return null;
                throw err;
              })
          : null;
        if (!user || !session) {
          await note("refused", ip);
          throw refused();
        }
        // One session at a time. After the new one exists, so of two sign-ins at once the later one stays.
        await deleteReviewSessionsUpTo(IDENTITY, new Date(session.createdAt), session.id);
        await note("ok", ip);
        await setSessionCookie(ctx, { session, user }, false, {
          maxAge: REVIEW_SESSION_MAX_MS / 1000,
        });
        return ctx.json({ ok: true });
      },
    ),
  },
} satisfies BetterAuthPlugin;
