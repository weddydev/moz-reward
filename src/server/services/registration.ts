import "server-only";
import { SHOP_TERMS_VERSION } from "@/lib/consent-versions";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import {
  APPLICATION_MESSAGES,
  type ApplicationField,
  type ApplicationInput,
  resolveCountry,
  validateApplication,
} from "@/lib/registration";
import { validatePin } from "@/lib/shop-settings";
import { publicScope } from "@/server/authz/scope";
import { PG, pgError } from "@/server/db/pg-error";
import { allowedCountries, demoMode } from "@/server/demo-mode";
import { AppError } from "@/server/errors";
import { lookupPostcode } from "@/server/integrations/postcodes";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  insertApplication,
  ONE_PER_EMAIL_PER_DAY,
  ONE_PER_FORM,
} from "@/server/repos/applications";
import { emailKey } from "@/server/security/email-key";
import {
  humanWait,
  ipLimit,
  type Limiter,
  limit,
  retryAfterSec,
  UNAVAILABLE_RETRY_SEC,
  userKey,
} from "@/server/security/rate-limit";
import { isTurnstileOutage, verifyTurnstile } from "@/server/security/turnstile";

/**
 * The public `/join` application (P2-08, PRODUCT §15, SECURITY §6). In order, so nothing is written for a
 * refused request: every field checked (all errors at once; the Shop Terms version shown must be the current one,
 * P5-05) → Turnstile (server-side, before any write) → the limits, set explicitly: 5 / hour / IP and 3 / 24 h / email
 * (DECISIONS 2 Dec; fail closed: a write that bots target) → the postcode exists (and the pin sits within 2 km of
 * it) → one transaction: the application (with the Shop Terms version) + its confirmation mail in the outbox (an
 * email outage never loses it). No user account is made here: the owner's account comes with activation (P2-09).
 *
 * Answers that reveal nothing about accounts: an email that already owns a shop gets the same "received" as
 * anyone (the application goes to the admins like any other); a second application from the same email inside 24
 * hours gets "we already have your application" (the 24-hour rule is the database's exclusion constraint).
 */
export const REGISTRATION_LIMITS = {
  /** Every attempt, before validation and Turnstile (SR-M1): bounds the outbound siteverify calls per IP. */
  attemptsPerIp: { max: 30, windowSec: 10 * 60 },
  perIp: { max: 5, windowSec: 60 * 60 },
  perEmail: { max: 3, windowSec: 24 * 60 * 60 },
} as const;

export const REGISTRATION_MESSAGES = {
  turnstile: "Please complete the security check and try again.",
  turnstileDown:
    "We couldn't run the security check just now. Please try again in a minute. Your answers are still here.",
  tooMany: (wait: string) =>
    `You've sent a few applications in a short time. Please try again in ${wait}.`,
  busy: "Applications are briefly unavailable. Please try again in a minute.",
  postcodeNotFound: "We couldn't find that postcode. Check it and try again.",
  pinTooFar: "The pin is more than 2 km from your postcode. Move it onto your shop.",
  /** P5-05 (C-132): the form showed an earlier (or unknown) Shop Terms version than the one in force now. */
  termsOutdated:
    "The Shop Terms have just been updated. Please reload the page, read them again and tick the box.",
} as const;

/**
 * The form as sent: the answers, the form load's id and the Shop Terms version the page showed (P5-05, C-132). The
 * server stores its own `SHOP_TERMS_VERSION` beside `terms_accepted_at`, and only when the two match: an answer given
 * to an earlier wording is refused, never stored as agreement to the new one (as a stale marketing consent is).
 */
export type ApplicationSubmission = ApplicationInput & {
  submissionId: string;
  termsVersion?: string | undefined;
};

export type SubmitOutcome = { status: "received" | "already_received" };

const fieldError = (errors: Partial<Record<ApplicationField, string>>): AppError =>
  new AppError(
    "VALIDATION",
    undefined,
    Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])),
  );

/** Each bucket in order, fail closed; null = "local" (local/test, no proxy): no per-IP bucket. */
async function enforce(
  limiter: Limiter,
  checks: Array<{ key: string; max: number; windowSec: number } | null>,
): Promise<void> {
  for (const check of checks) {
    if (!check) continue;
    const result = await limiter({ ...check, onError: "closed" });
    if (result.ok) continue;
    if (result.degraded) {
      throw new AppError("UNAVAILABLE", REGISTRATION_MESSAGES.busy, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    }
    const wait = retryAfterSec(result);
    throw new AppError("RATE_LIMITED", REGISTRATION_MESSAGES.tooMany(humanWait(wait)), undefined, {
      retryAfterSec: wait,
    });
  }
}

export async function submitApplication(
  input: ApplicationSubmission,
  ctx: {
    ip: string;
    turnstileToken: string | null;
    /** Test seams (integration tests drive a Redis outage and a Cloudflare outage). */
    limiter?: Limiter;
    verify?: typeof verifyTurnstile;
    now?: Date;
    /** DI-01: the countries this request may use (the action passes the request's demo mode); default from env. */
    countries?: readonly CountryCode[];
  },
): Promise<SubmitOutcome> {
  const limiter = ctx.limiter ?? limit;
  await enforce(limiter, [
    ipLimit("registration-attempt", ctx.ip, REGISTRATION_LIMITS.attemptsPerIp),
  ]);

  const countries = ctx.countries ?? allowedCountries(demoMode());
  const checked = validateApplication(input, { countries });
  const errors: Partial<Record<ApplicationField, string>> = checked.ok ? {} : { ...checked.errors };
  // An unticked box keeps its own message; a ticked one must be for the wording in force now.
  if (!errors.termsAccepted && input.termsVersion !== SHOP_TERMS_VERSION) {
    errors.termsAccepted = REGISTRATION_MESSAGES.termsOutdated;
  }
  if (!checked.ok || Object.keys(errors).length > 0) throw fieldError(errors);
  const app = checked.value;
  // validateApplication refused any country outside `countries`, so this is the same answer, never null here.
  const country = resolveCountry(input.country, countries) ?? "GB";

  const human = await (ctx.verify ?? verifyTurnstile)(ctx.turnstileToken, ctx.ip);
  if (!human.ok) {
    if (isTurnstileOutage(human.reason)) {
      throw new AppError("UNAVAILABLE", REGISTRATION_MESSAGES.turnstileDown, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    }
    throw new AppError("VALIDATION", REGISTRATION_MESSAGES.turnstile);
  }

  // UK only: the postcode must exist; postcodes.io down → the application goes ahead on the typed address (manual
  // entry). Outside the UK there is no lookup (DI-01): the pin, required and inside the country, places the shop.
  const lookup =
    country === "GB" && app.postcode
      ? await lookupPostcode(app.postcode)
      : { kind: "skipped" as const };
  if (lookup.kind === "not_found" || lookup.kind === "invalid") {
    throw fieldError({ postcode: REGISTRATION_MESSAGES.postcodeNotFound });
  }
  if (lookup.kind === "found") {
    app.postcode = lookup.result.postcode;
    if (app.pin) {
      const pin = validatePin(app.pin, { lat: lookup.result.lat, lng: lookup.result.lng });
      if (!pin.ok) {
        throw fieldError({
          pin:
            pin.error === "pin_too_far"
              ? REGISTRATION_MESSAGES.pinTooFar
              : APPLICATION_MESSAGES.pin,
        });
      }
    }
  }

  // After the postcode (CR-M2): a mistyped postcode or pin doesn't use up the IP's or the email's attempts.
  await enforce(limiter, [
    ipLimit("registration", ctx.ip, REGISTRATION_LIMITS.perIp),
    { key: userKey("registration", emailKey(app.email)), ...REGISTRATION_LIMITS.perEmail },
  ]);

  const scope = publicScope("P2-08: a /join application from an anonymous visitor");
  const applicationId = newId();
  try {
    await transaction(scope, async (tx) => {
      await insertApplication(scope, tx, {
        id: applicationId,
        submissionId: input.submissionId,
        country,
        payload: app,
        termsAcceptedAt: ctx.now ?? new Date(),
        termsVersion: SHOP_TERMS_VERSION,
      });
      await writeOutbox(scope, tx, "email", "application-received", { applicationId });
    });
    log().info({ applicationId, plan: app.plan, country }, "shop application received");
    return { status: "received" };
  } catch (err) {
    const { code, constraint } = pgError(err);
    // The same form again (a double click, a retried request): it is already in, so the same answer.
    if (code === PG.UNIQUE_VIOLATION && constraint === ONE_PER_FORM) return { status: "received" };
    if (code === PG.EXCLUSION_VIOLATION && constraint === ONE_PER_EMAIL_PER_DAY) {
      return { status: "already_received" };
    }
    throw err;
  }
}
