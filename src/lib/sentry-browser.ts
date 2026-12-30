import {
  breadcrumbsIntegration,
  dedupeIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  type ErrorEvent,
} from "@sentry/browser";
import {
  BROWSER_SENTRY_DSN,
  scrubBreadcrumb,
  scrubEvent,
  sentryDataCollection,
} from "./sentry-scrub";

/**
 * Browser Sentry (P0-13), loaded lazily from src/instrumentation-client.ts when NEXT_PUBLIC_SENTRY_ENABLED.
 * Errors only: no tracing, replay, sessions or client reports (each would be a request per page load against
 * the tunnel's per-IP limit). Integrations listed explicitly (ENGINEERING §14, DECISIONS P0-13 Sentry): uncaught
 * errors and rejections, linked causes, dedupe, page URL/user agent (scrubbed), and breadcrumbs (no console
 * breadcrumbs: that is a separate integration we do not add). Events go to our tunnel, scrubbed here and again there, at most 10 per page load.
 */
const MAX_EVENTS_PER_PAGE = 10;

/**
 * Safari reports a request that a page load cut off as an uncaught error, even when the code catches it (KI-64):
 * "<address> due to access control checks." Dropped only for our own origin and the background requests known to be
 * cut this way: page prefetches and refreshes, the realtime streams, the member card and the celebration check. The bare
 * "Load failed" (KI-52) stays reported: Safari uses the same words when the connection is really lost.
 */
const CANCELLED_LOAD = /(\S+) due to access control checks\.?$/;
const CANCELLED_PATHS =
  /^\/api\/(?:sse\/(?:me|shop\/[0-9a-f-]{36})|me\/(?:member-qr|celebration))$/;

function isCancelledRequest(message: string): boolean {
  const address = CANCELLED_LOAD.exec(message)?.[1];
  if (!address) return false;
  try {
    // Not `URL.parse`: Safari has it from version 18 only.
    const url = new URL(address, location.origin);
    return (
      url.origin === location.origin &&
      (url.searchParams.has("_rsc") || CANCELLED_PATHS.test(url.pathname))
    );
  } catch {
    return false;
  }
}

/** The whole event is a cancelled request; an error of ours with one as its cause is reported. */
function isCancelledLoad(event: ErrorEvent): boolean {
  const values = event.exception?.values ?? [];
  return values.length > 0 && values.every((v) => isCancelledRequest(v.value ?? ""));
}

export function initBrowserSentry(): void {
  let sent = 0;
  init({
    dsn: BROWSER_SENTRY_DSN,
    tunnel: "/api/monitoring",
    defaultIntegrations: false,
    integrations: [
      globalHandlersIntegration({ onerror: true, onunhandledrejection: true }),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      breadcrumbsIntegration({ dom: true, fetch: true, history: true, xhr: true, sentry: false }),
    ],
    sendClientReports: false,
    dataCollection: sentryDataCollection(),
    sampleRate: 1,
    maxBreadcrumbs: 30,
    beforeSend(event) {
      if (isCancelledLoad(event)) return null;
      if (sent >= MAX_EVENTS_PER_PAGE) return null;
      sent++;
      return scrubEvent(event);
    },
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
}
