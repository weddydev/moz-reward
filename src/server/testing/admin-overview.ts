import "server-only";
import {
  OVERVIEW_CACHE_SEC,
  type OverviewAggregates,
  overviewAggregatesSchema,
} from "@/lib/admin-overview";
import { cacheKey, cacheRedis } from "@/server/cache";
import { overviewCacheKey } from "@/server/services/admin-overview";

/**
 * P4-08 (FOLLOWUPS P3 close LOW, now a P4-08 criterion): the admin_owner @visual snapshot shows the Overview's data
 * board with fixed numbers instead of hiding it. The E2E database holds every other spec's shops and visits, so the
 * snapshot's numbers come from here: fixed aggregates (fixed dates too, so the chart's axis never moves) put in the
 * admin owner role's Overview cache for its usual 60 s, read by the real page through the real service; `clear`
 * removes them straight after the shot. APP_ENV=test only (the test API's walls).
 */
export const OVERVIEW_FIXTURE: OverviewAggregates = overviewAggregatesSchema.parse({
  kpis: {
    shopsActive: 128,
    shopsRestricted: 3,
    shopsSuspended: 1,
    members: 14_250,
    visits7d: 2_310,
    gold7d: 48_600,
    applicationsWaiting: 4,
  },
  activity: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    visits: 240 + ((i * 37) % 120),
  })),
  regions: {
    top: [
      { area: "M", shops: 34 },
      { area: "SW", shops: 22 },
      { area: "B", shops: 18 },
      { area: "LS", shops: 12 },
    ],
    other: 42,
  },
  plansExpiring: 2,
  dataRequestsDue: 1,
  dataRequestsOverdue: 0,
  recoveriesWaiting: 1,
  failedJobs: 0,
  integrityOpen: 0,
  fraudOpen: { high: 2, medium: 5, low: 9 },
  // P4-04: no moderation alerts in the shot, so the admin_owner @visual baselines stay P4-08's (the alerts are
  // covered by view.test.ts and admin-overview.test.ts).
  moderationOpen: 0,
  moderationBreached: 0,
  appealsWaiting: 0,
});

export async function setOverviewFixture(on: boolean): Promise<void> {
  const key = cacheKey(overviewCacheKey("owner"));
  if (on) {
    await cacheRedis().set(key, JSON.stringify(OVERVIEW_FIXTURE), "EX", OVERVIEW_CACHE_SEC);
  } else {
    await cacheRedis().del(key);
  }
}
