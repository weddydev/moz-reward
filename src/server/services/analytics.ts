import "server-only";
import { parseShopId } from "@/lib/brand";
import { CSV_BOM } from "@/lib/csv";
import {
  type AnalyticsRange,
  type AnalyticsReport,
  analyticsCsv,
  analyticsReport,
  analyticsWindow,
  parseRange,
} from "@/lib/dashboard/analytics";
import { londonDate } from "@/lib/time";
import { requireShopRole, type ShopReadScope, type ViewAsScope } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { AppError, isAppError } from "@/server/errors";
import { readAnalytics, readTopCustomers, type TopCustomer } from "@/server/repos/analytics";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { errorResponse } from "./receipt-download";

/**
 * Shop Analytics (P2-07, PRODUCT §14): the report behind the page and its CSV, and the owner's top customers.
 * The page and the CSV are the shop team's (owner and staff, the Analytics route's roles); top customers name
 * people, so they are the owner's only, checked here on the server whatever the page renders.
 */

export async function loadAnalytics(
  scope: ShopReadScope,
  range: AnalyticsRange,
  now: Date,
): Promise<AnalyticsReport> {
  const { days, from, to } = analyticsWindow(now, range);
  const read = await readAnalytics(scope, { from, to });
  return analyticsReport({
    days,
    daily: read.daily,
    membersAtStart: read.membersAtStart,
    range: read.range,
  });
}

/** The period's top customers, for the shop's owner only (FORBIDDEN for staff, whoever asks). */
export async function loadTopCustomers(
  shopId: string,
  range: AnalyticsRange,
  now: Date,
): Promise<TopCustomer[]> {
  const scope = await requireShopRole(shopId, ["owner"]);
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const { from, to } = analyticsWindow(now, range);
  return readTopCustomers(scope, { from, to });
}

/** The same list for an admin viewing the shop read-only (P2-12): the view stands for the owner's page. */
export function loadTopCustomersInView(
  scope: ViewAsScope,
  range: AnalyticsRange,
  now: Date,
): Promise<TopCustomer[]> {
  const { from, to } = analyticsWindow(now, range);
  return readTopCustomers(scope, { from, to });
}

export const ANALYTICS_CSV_LIMITS = {
  ip: { max: 60, windowSec: 60 },
  user: { max: 20, windowSec: 60 },
} as const;

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

/**
 * `GET /api/shops/<shopId>/analytics?range=7|30|90`: the report as CSV, aggregates only (no person's name,
 * contact or member ID; `ANALYTICS_CSV_COLUMNS`). Per-IP limit → the caller's role in that shop (owner or staff)
 * → per-user limit → the file (attachment, no-store). Limits fail open: an authenticated read of the caller's
 * own shop's totals.
 */
export async function downloadAnalyticsCsv(request: Request, rawShopId: string): Promise<Response> {
  try {
    const ip = ipLimit("analytics-csv", clientIp(request.headers), ANALYTICS_CSV_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const principal = await currentPrincipal();
    const shopId = parseShopId(rawShopId);
    if (!shopId) throw new AppError("NOT_FOUND");
    const scope = await requireShopRole(shopId, ["owner", "staff"], principal);
    const perUser = await limit({
      key: userKey("analytics-csv", scope.userId),
      ...ANALYTICS_CSV_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);
    const range = parseRange(new URL(request.url).searchParams.get("range") ?? undefined);
    const now = new Date();
    const report = await loadAnalytics(scope, range, now);
    const name = `moz-analytics-${String(range)}-days-${londonDate(now)}.csv`;
    return new Response(CSV_BOM + analyticsCsv(report.days), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Security-Policy": FILE_CSP, // the proxy sets the same (isFileRoute, KI-121)
        "X-Content-Type-Options": "nosniff",
        ...NO_STORE,
      },
    });
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
