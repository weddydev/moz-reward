import { z } from "zod";

/**
 * The admin Overview (screen 19; PRODUCT §16; P2-15 plan §6, design check LOW 2): which admin role sees which
 * section, and the shape of `admin_overview()`'s answer (0089). The definer already returns NULL for a section the
 * caller's role may not see; the page's view model drops them by this table too, so a client component only ever
 * receives what its role may see.
 */

export type OverviewRole = "owner" | "support" | "moderator" | "finance";

const ALL: readonly OverviewRole[] = ["owner", "support", "moderator", "finance"];

export const OVERVIEW_SECTIONS = {
  kpis: ALL,
  activity: ALL,
  regions: ALL,
  /** The newest pending applications (their own repo and role check; applications hold personal details). */
  applications: ["owner", "support", "finance"],
  plansExpiring: ["owner", "finance"],
  dataRequests: ["owner", "support"],
  recoveries: ["owner", "support"],
  /** Failed jobs, a stale worker and open integrity issues (the System page is the owner's). */
  system: ["owner"],
  /** P4-08: open fraud flags by severity, for the fraud monitor's admins (route matrix, DECISIONS 12 Nov). */
  fraud: ["owner", "support", "moderator"],
  /** P4-04: open queue items, those past the 48-hour review time, appeals waiting (plan §8). */
  moderation: ["owner", "moderator"],
} as const satisfies Record<string, readonly OverviewRole[]>;

export type OverviewSection = keyof typeof OVERVIEW_SECTIONS;

export const canSeeSection = (role: OverviewRole, section: OverviewSection): boolean =>
  (OVERVIEW_SECTIONS[section] as readonly OverviewRole[]).includes(role);

/** How long one role's numbers are kept in redis-cache (identical for every admin of a role). */
export const OVERVIEW_CACHE_SEC = 60;

/** The days in the activity chart (UK days, oldest first, ending today). */
export const OVERVIEW_ACTIVITY_DAYS = 30;

/** Regions listed by name; the rest are summed as "Other". */
export const OVERVIEW_TOP_REGIONS = 10;

const count = z.number().int().min(0);
const maybe = count.nullable();

export const overviewAggregatesSchema = z.object({
  kpis: z.object({
    shopsActive: count,
    shopsRestricted: count,
    shopsSuspended: count,
    members: count,
    visits7d: count,
    /** Reversals subtract, so a quiet week of refunds can go below zero. */
    gold7d: z.number().int(),
    applicationsWaiting: count,
  }),
  activity: z
    .array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), visits: count }))
    .length(OVERVIEW_ACTIVITY_DAYS),
  regions: z.object({
    top: z
      .array(z.object({ area: z.string().regex(/^[A-Z]{1,2}$/), shops: count }))
      .max(OVERVIEW_TOP_REGIONS),
    other: count,
  }),
  plansExpiring: maybe,
  dataRequestsDue: maybe,
  dataRequestsOverdue: maybe,
  recoveriesWaiting: maybe,
  failedJobs: maybe,
  integrityOpen: maybe,
  fraudOpen: z.object({ high: count, medium: count, low: count }).nullable(),
  moderationOpen: maybe,
  moderationBreached: maybe,
  appealsWaiting: maybe,
});

export type OverviewAggregates = z.infer<typeof overviewAggregatesSchema>;

/** The aggregates with every section the role may not see set to NULL (the definer's rule, applied again). */
export function maskForRole(role: OverviewRole, a: OverviewAggregates): OverviewAggregates {
  const show = (section: OverviewSection, n: number | null): number | null =>
    canSeeSection(role, section) ? n : null;
  return {
    ...a,
    plansExpiring: show("plansExpiring", a.plansExpiring),
    dataRequestsDue: show("dataRequests", a.dataRequestsDue),
    dataRequestsOverdue: show("dataRequests", a.dataRequestsOverdue),
    recoveriesWaiting: show("recoveries", a.recoveriesWaiting),
    failedJobs: show("system", a.failedJobs),
    integrityOpen: show("system", a.integrityOpen),
    fraudOpen: canSeeSection(role, "fraud") ? a.fraudOpen : null,
    moderationOpen: show("moderation", a.moderationOpen),
    moderationBreached: show("moderation", a.moderationBreached),
    appealsWaiting: show("moderation", a.appealsWaiting),
  };
}
