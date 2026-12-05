import "server-only";
import {
  canSeeSection,
  maskForRole,
  OVERVIEW_CACHE_SEC,
  type OverviewAggregates,
  overviewAggregatesSchema,
  type OverviewRole,
} from "@/lib/admin-overview";
import type { AdminScope } from "@/server/authz/scope";
import { cached, cacheRedis } from "@/server/cache";
import { adminRead } from "@/server/repos/_base";
import { readOverviewAggregates } from "@/server/repos/admin-overview";
import { type ApplicationListItem, listApplications } from "@/server/repos/application-reviews";
import type { Redis } from "ioredis";

/*
 * The admin Overview (screen 19; PRODUCT §16; P2-15 plan §6, design check LOW 2). Every admin role opens it; what each
 * sees is filtered in the definer (NULL sections) and again here. One `adminRead` per view (one `admin.read` row,
 * entity `overview`, also when the numbers come from the cache). The numbers are kept 60 s per role in redis-cache
 * (aggregates only, identical for every admin of a role; the cache fails open: down → computed live). The newest
 * pending applications come from their own repo, only for the roles that may read applications, never cached.
 */

export const OVERVIEW_APPLICATIONS = 5;

const KEY_VERSION = "v1";
export const overviewCacheKey = (role: OverviewRole): string =>
  `admin-overview:${KEY_VERSION}:${role}`;

export type AdminOverview = {
  role: OverviewRole;
  aggregates: OverviewAggregates;
  /** Null when the role may not read applications. */
  applications: ApplicationListItem[] | null;
};

export type OverviewDeps = { redis?: Redis };

// admin-scope: the admin console's platform-wide aggregates (no rows) and the newest applications for the roles that
// read applications, audited by adminRead
export async function readAdminOverview(
  scope: AdminScope,
  deps: OverviewDeps = {},
): Promise<AdminOverview> {
  const role = scope.role;
  return adminRead(scope, { entity: "overview", reason: "overview" }, async (tx) => {
    // A cached value is checked again: the page never draws numbers of the wrong shape.
    const aggregates = overviewAggregatesSchema.parse(
      await cached(
        overviewCacheKey(role),
        OVERVIEW_CACHE_SEC,
        () => readOverviewAggregates(scope, tx),
        deps.redis ?? cacheRedis(),
      ),
    );
    const applications = canSeeSection(role, "applications")
      ? await listApplications(scope, tx, {
          status: "pending",
          after: null,
          limit: OVERVIEW_APPLICATIONS,
        })
      : null;
    return { role, aggregates: maskForRole(role, aggregates), applications };
  });
}
