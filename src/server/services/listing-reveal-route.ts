import "server-only";
import { z } from "zod";
import { revealSignInPath } from "@/lib/marketplace/reveal";
import { requestIdOr } from "@/lib/request-id";
import { readJsonBody } from "@/server/actionTemplate";
import { assertReviewTarget } from "@/server/auth/review-actions";
import { currentPrincipal } from "@/server/authz/principal";
import { AppError, errorResult, isAppError, validationError } from "@/server/errors";
import { requestLogger } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { RevealRefused, revealListingNumber } from "./listing-reveal";
import { assertMarketplaceOn, requireMarketplaceCustomer } from "./marketplace-gate";

/**
 * `POST /api/market/reveal` (P4-03 plan §3, D6, §9 MUST 1, SHOULD 4, LOW 2): a POST route, not a server action, so the
 * answer has no RSC payload and never enters the router cache. Every answer, success or refusal, is
 * `Cache-Control: private, no-store` with `Vary: Cookie`. Checks in order: same origin; a JSON body
 * (`Content-Type: application/json`, at most 4 KB, `{ listingId, turnstileToken? }`); the `marketplace` flag (off →
 * 404); a session (none → 401 with a sign-in link back to this listing, built from the validated id only); a
 * customer account (staff and admin refused), not one with shops outside the UK only (IC-4); then the service. The body and the answer are never logged.
 */
const HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie" } as const;
const MAX_BODY_BYTES = 4 * 1024;

export const REVEAL_INPUT = z
  .object({
    listingId: z.uuid().transform((id) => id.toLowerCase()),
    turnstileToken: z.string().min(1).max(2048).optional(),
  })
  .strict();

const isJson = (contentType: string | null): boolean =>
  (contentType ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

export async function revealNumberRoute(request: Request): Promise<Response> {
  const requestId = requestIdOr(request.headers.get("x-request-id"));
  const ip = clientIp(request.headers);
  let signIn: string | undefined;
  try {
    assertSameOrigin(request);
    if (!isJson(request.headers.get("content-type"))) {
      throw new AppError("VALIDATION", "The request body must be JSON.");
    }
    await assertMarketplaceOn();
    const parsed = REVEAL_INPUT.safeParse(await readJsonBody(request, MAX_BODY_BYTES));
    if (!parsed.success) throw validationError(parsed.error);
    const input = parsed.data;
    const principal = await currentPrincipal();
    if (!principal) {
      signIn = revealSignInPath(input.listingId);
      throw new AppError("UNAUTHENTICATED");
    }
    const scope = await requireMarketplaceCustomer(principal, "market.reveal");
    await assertReviewTarget(principal, "market.reveal", input, scope);
    const data = await revealListingNumber(scope, input, { ip, requestId });
    return Response.json({ data }, { status: 200, headers: HEADERS });
  } catch (err) {
    let appError: AppError;
    if (isAppError(err)) {
      appError = err;
    } else {
      requestLogger(requestId, { action: "market.reveal" }).error({ err }, "unexpected error");
      reportUnexpected(err, { where: "market.reveal", requestId });
      appError = new AppError("INTERNAL");
    }
    const body = errorResult(appError);
    const reason = appError instanceof RevealRefused ? appError.reason : undefined;
    return Response.json(
      {
        ...body,
        error: { ...body.error, ...(reason ? { reason } : {}) },
        ...(signIn ? { signIn } : {}),
      },
      {
        status: appError.status,
        headers: {
          ...HEADERS,
          ...(appError.retryAfterSec !== undefined
            ? { "Retry-After": String(appError.retryAfterSec) }
            : {}),
        },
      },
    );
  }
}
