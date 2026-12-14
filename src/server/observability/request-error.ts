import "server-only";
import { REQUEST_ID_PATTERN } from "@/lib/request-id";
import { log } from "@/server/log";
import { reportUnexpected } from "./sentry";

/** Next's `onRequestError` (src/instrumentation.ts): log with the request id, then Sentry + developer alert. */
export function reportRequestError(
  err: unknown,
  headers: Record<string, string | string[] | undefined>,
  routePath: string,
  routeType: string,
): void {
  const raw = headers["x-request-id"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  // P5-07 (SECURITY §5): a malformed client value is dropped, never logged or sent to Sentry.
  const requestId = first && REQUEST_ID_PATTERN.test(first) ? first : undefined;
  const digest =
    typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : undefined;
  log().error({ err, requestId, route: routePath, routeType, digest }, "request error");
  reportUnexpected(err, {
    where: `${routeType} ${routePath}`,
    ...(requestId ? { requestId } : {}),
  });
}
