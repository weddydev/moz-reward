import "../../../scripts/load-env";
import "server-only";
import { and, eq, isNull, like, notExists } from "drizzle-orm";
import {
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_DESCRIPTIONS,
  CONTENT_SETTING_KEYS,
  CONTENT_SETTING_SCHEMAS,
} from "@/lib/content-settings";
import { isDirectRun } from "@/lib/is-direct-run";
import { env } from "@/server/env";
import { purposeKey } from "@/server/security/keys";
import { recordAudit } from "@/server/services/audit";
import { FLAGS } from "@/server/services/flags";
import { type Database, dbAs, setDbProcess } from "./client";
import { demoEmailBase, privilegedTotpCheck, resetDemo, runDemoSeed } from "./demo-seed";
import { auditLogs, contentSettings, featureFlags, gamePlatformSettings } from "./schema";

/**
 * `pnpm db:seed` (P0-03): idempotent baseline data every environment except production needs. Inserts only
 * what is missing (ON CONFLICT DO NOTHING), so a re-run never overwrites an admin's changes.
 * Then the demo data (P0-16, `demo-seed.ts`): three shops and one account per role, also idempotent.
 * `pnpm db:seed --reset` (staging: weekly and before each demo) deletes the demo rows first and re-creates
 * them with the same ids, codes and credentials. Sign-in details are never printed here (deploy logs);
 * `pnpm demo:credentials` shows them.
 */

export function seedPlan(): {
  flags: { key: string; enabled: boolean; description: string }[];
  content: { key: string; value: unknown; description: string }[];
} {
  return {
    flags: Object.entries(FLAGS).map(([key, description]) => ({
      key,
      // P4-07: the game rewards kill switch starts on (shops still start off); every other flag off.
      enabled: key === "game_rewards",
      description,
    })),
    // Every content setting key with its default (src/lib/content-settings.ts, P4-01).
    content: CONTENT_SETTING_KEYS.map((key) => ({
      key,
      value: structuredClone(CONTENT_SETTING_DEFAULTS[key]),
      description: CONTENT_SETTING_DESCRIPTIONS[key],
    })),
  };
}

/**
 * fix-qa-1212 Customer 5 (human, 12 Dec; H-65): on staging the seed turns review help on, so the demo shows "Help me
 * write it ✦". Only while no admin has set the flag: `updated_by` is NULL and, as that is also what deleting the admin's
 * account leaves, no admin's switch is in the audit log. An admin's off stays off. Never anywhere
 * else: production keeps it off until launch (H-65), and local/test start from the baseline. The switch and its audit row
 * (`feature_flag.set`, by the system) commit together.
 */
export async function seedStagingReviewHelp(
  database: Database,
  appEnv: string | undefined,
): Promise<boolean> {
  if (appEnv !== "staging") return false;
  return database.transaction(async (tx) => {
    const turned = await tx
      .update(featureFlags)
      .set({ enabled: true })
      .where(
        and(
          eq(featureFlags.key, "ai_review_help"),
          eq(featureFlags.enabled, false),
          isNull(featureFlags.updatedBy),
          notExists(
            tx
              .select({ id: auditLogs.id })
              .from(auditLogs)
              .where(
                and(
                  eq(auditLogs.entity, "feature_flag"),
                  eq(auditLogs.entityId, "ai_review_help"),
                  eq(auditLogs.action, "feature_flag.set"),
                  like(auditLogs.actorRole, "admin:%"),
                ),
              ),
          ),
        ),
      )
      .returning({ key: featureFlags.key });
    if (turned.length === 0) return false;
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "feature_flag.set",
      entity: "feature_flag",
      entityId: "ai_review_help",
      meta: { enabled: true, source: "db:seed" },
    });
    return true;
  });
}

export function assertSeedAllowed(appEnv: string | undefined): void {
  if (appEnv === "production")
    throw new Error(
      "db:seed never runs in production (demo/baseline data is for local, test and staging).",
    );
  // P3-14 security review LOW 4: an allowlist, so an unexpected or missing APP_ENV is refused too.
  if (appEnv !== "local" && appEnv !== "test" && appEnv !== "staging")
    throw new Error(`db:seed runs in local, test and staging only (APP_ENV=${String(appEnv)})`);
}

export async function runSeed(
  database: Database,
): Promise<{ flags: number; content: number; repaired: number }> {
  const plan = seedPlan();
  return database.transaction(async (tx) => {
    const flags = await tx
      .insert(featureFlags)
      .values(plan.flags)
      .onConflictDoNothing()
      .returning();
    const content = await tx
      .insert(contentSettings)
      .values(plan.content)
      .onConflictDoNothing()
      .returning();
    // P4-07: migration 0121 inserts the platform game row; a database emptied since (tests) gets it back.
    await tx.insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
    // A stored value that fails its key's schema is never used (the default is). Such a value can only be an older
    // seed's shape (the P0-03 categories were plain labels; the editor validates every save), so it is replaced.
    let repaired = 0;
    for (const key of CONTENT_SETTING_KEYS) {
      const [row] = await tx
        .select({ value: contentSettings.value })
        .from(contentSettings)
        .where(eq(contentSettings.key, key));
      if (row && !CONTENT_SETTING_SCHEMAS[key].safeParse(row.value).success) {
        await tx
          .update(contentSettings)
          .set({ value: structuredClone(CONTENT_SETTING_DEFAULTS[key]) })
          .where(eq(contentSettings.key, key));
        repaired += 1;
      }
    }
    return { flags: flags.length, content: content.length, repaired };
  });
}

/**
 * C-07 (audit SEC-2): a staff/admin account without TOTP could enrol an authenticator with the password alone.
 * On staging that fails the seed; locally it is a warning (developers create throwaway accounts).
 */
export function assertNoPasswordOnlyStaff(appEnv: string | undefined, userIds: string[]): void {
  if (userIds.length === 0) return;
  // P5-07 (FOLLOWUPS L220): a count and the user ids only; the message lands in deploy logs, so never an email.
  const message = `${String(userIds.length)} staff/admin account(s) have no two-step verification (user ids: ${userIds.join(", ")})`;
  if (appEnv === "staging") throw new Error(`${message}. Remove them or enrol TOTP, then re-run.`);
  console.warn(`[db] warning: ${message}`);
}

/**
 * P2-16 step K (KI-336; security design check 7 Dec, DECISIONS "P2-16 K"): the load seed's staff (no credential, no
 * passkey, load shops only, `privilegedTotpCheck`) are left out of the C-07 check only while a load run is live:
 * `moz-deploy` passes `LOAD_SEED_ALLOWED=1` to the seed process on staging only while the load seed's 6 h backstop
 * timer is active. Without the flag, and always in production, every account is checked as before.
 */
export const excludeLoadSeedStaff = (
  appEnv: string | undefined,
  flag: string | undefined,
): boolean => appEnv !== undefined && appEnv !== "production" && flag === "1";

/** The seed's one line about the load staff it left out: a count, never an address. */
export const loadSeedNote = (n: number): string | null =>
  n > 0
    ? `[db] ${String(n)} load-seed staff account(s) without two-step verification left out of the check (no credential or passkey; P2-16 load seed)`
    : null;

/**
 * Active team or admin accounts without two-step that the check passes because an invite to their address is open
 * (P2-A review LOW): a warning on every environment, never a failure, so an account that already exists can't stop a
 * staging deploy (DECISIONS 30 Dec). Ids only: the line lands in deploy logs.
 */
export const teamUnderInviteNote = (userIds: string[]): string | null =>
  userIds.length > 0
    ? `[db] warning: ${String(userIds.length)} active staff/admin account(s) without two-step verification passed because an invite to their address is open (user ids: ${userIds.join(", ")})`
    : null;

async function main(): Promise<void> {
  const appEnv = process.env.APP_ENV;
  assertSeedAllowed(appEnv);
  const reset = process.argv.includes("--reset");
  // SECURITY §3: seeds that cross shops run as moz_worker (DATABASE_URL_WORKER), never as the owner.
  setDbProcess("worker");
  const database = dbAs("system");
  const inserted = await runSeed(database);
  if (await seedStagingReviewHelp(database, appEnv))
    console.warn("[db] staging: review help switched on (no admin had set it; H-65)");
  console.warn(
    `[db] seed done: ${String(inserted.flags)} feature flags and ${String(inserted.content)} content settings inserted (existing rows kept)`,
  );

  const emailBase = demoEmailBase(appEnv, env().DEMO_EMAIL_BASE);
  if (reset) {
    const removed = await resetDemo(database);
    console.warn(
      `[db] demo reset: ${String(removed.users)} accounts and ${String(removed.shops)} shops removed`,
    );
  }
  const demo = await runDemoSeed(database, {
    key: purposeKey("demo-seed"),
    emailBase,
    authSecret: env().AUTH_SECRET,
  });
  console.warn(
    `[db] demo seed done: ${String(demo.shops)} shops, ${String(demo.users)} accounts, ${String(demo.staff)} staff, ${String(demo.admins)} admin, ${String(demo.memberships)} membership, ${String(demo.programmes)} loyalty programme, ${String(demo.referrals)} referral and ${String(demo.recaps)} monthly recap rows; P3 engagement: ${String(demo.members)} regulars, ${String(demo.feedback)} feedback, ${String(demo.suggestions)} suggestions, ${String(demo.announcements)} announcement rows, ${String(demo.offers)} Brew & Bloom offers published as its owner; P4 Market: ${String(demo.sellers)} sellers, ${String(demo.market?.listings ?? 0)} listings, ${String(demo.market?.photos ?? 0)} listing photos, ${String(demo.market?.approved ?? 0)} approved, ${String(demo.market?.reports ?? 0)} reports, ${String(demo.market?.appeals ?? 0)} appeals, ${String(demo.market?.scores ?? 0)} board scores inserted (existing rows kept). Sign-in details: pnpm demo:credentials`,
  );
  const totp = await privilegedTotpCheck(database, {
    excludeLoadSeed: excludeLoadSeedStaff(appEnv, env().LOAD_SEED_ALLOWED),
  });
  const note = loadSeedNote(totp.loadSeedLeftOut);
  if (note) console.warn(note);
  const underInvite = teamUnderInviteNote(totp.onTeamUnderInviteIds);
  if (underInvite) console.warn(underInvite);
  assertNoPasswordOnlyStaff(appEnv, totp.unprotectedIds);
  process.exit(0);
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error("[db] seed failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
