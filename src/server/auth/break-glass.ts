import "server-only";
import { authScope, type SystemScope } from "@/server/authz/scope";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import type { AlertKind } from "@/server/ops/alert-kinds";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { hashIp, recordAudit } from "@/server/services/audit";

/**
 * P5-07 (plan docs/plans/p5-07.md row 7; design check MED-9): the sealed break-glass owner's alerts. Every sign-in
 * writes its audit row **and** an `email:ops-alert` outbox row in one transaction, so the alert can't be lost
 * between them: if that write fails the sign-in is refused (the caller throws). The outbox row bypasses the
 * deduplicating alerter (each event is its own email to both developers) and the relay delivers it within its
 * first pass, retried by the queue while the mail transport is down. Failed attempts (password or code) are audited
 * every time and alert at most once per account per 15 minutes (step E2, MED-4: `recordBreakGlassFailure`). Ids and hashes only: no email address, no raw IP.
 */
const BREAK_GLASS = authScope("break-glass: the sign-in alert and its audit row (P5-07 MED-9)");

/** Where a session came from, for the alert (never a credential). */
export type BreakGlassMethod = "totp" | "backup-code" | "passkey" | "other";

export function breakGlassMethod(path: string | undefined): BreakGlassMethod {
  if (path === "/two-factor/verify-totp") return "totp";
  if (path === "/two-factor/verify-backup-code") return "backup-code";
  if (path === "/passkey/verify-authentication") return "passkey";
  return "other";
}

/** The outbox writer, injectable so a test can make it fail (the sign-in must then be refused). */
export type BreakGlassOutbox = typeof writeOutbox;

function alertPayload(kind: AlertKind, detail: Record<string, unknown>, suppressed = 0) {
  return {
    kind,
    category: "security" as const,
    suppressed,
    summary: false,
    at: new Date().toISOString(),
    detail,
  };
}

/** Step E2 (E review LOW-6): the CLI created or removed the break-glass account, inside its own transaction. */
export async function recordBreakGlassChange(
  scope: SystemScope,
  tx: Parameters<BreakGlassOutbox>[1],
  input: { userId: string; action: "created" | "removed" },
): Promise<void> {
  await writeOutbox(
    scope,
    tx,
    "email",
    "ops-alert",
    alertPayload("auth.break_glass_changed", { userId: input.userId, action: input.action }),
  );
}

/** A break-glass session is being created: audit row + critical alert, one transaction. Throws if not written. */
export async function recordBreakGlassSignIn(
  input: { userId: string; ip: string | null; method: BreakGlassMethod },
  outbox: BreakGlassOutbox = writeOutbox,
): Promise<void> {
  const detail = {
    userId: input.userId,
    method: input.method,
    ...(input.ip ? { ipHash: hashIp(input.ip) } : {}),
  };
  await transaction(BREAK_GLASS, async (tx) => {
    await recordAudit(tx, {
      actorId: input.userId,
      actorRole: "admin",
      action: "auth.break_glass_sign_in",
      entity: "user",
      entityId: input.userId,
      meta: { method: input.method },
      ip: input.ip,
    });
    await outbox(
      BREAK_GLASS,
      tx,
      "email",
      "ops-alert",
      alertPayload("auth.break_glass_sign_in", detail),
    );
  });
}

/**
 * Step E2 (E review MED-4): failed attempts alert at most once per account per 15 minutes, so a password-guessing run
 * can't drain the email quota. The first failure in a window sends the alert; the rest are counted, and the next
 * window's alert carries that count (`suppressed`). Every failure still writes its audit row. Sign-ins are never
 * deduplicated. Redis down: the alert is sent (better one email too many than a missed one).
 * Every password-step failure shares the window, with or without a reason (H review MED 1: an off-allowlist one is
 * decided from the email and source IP before the password is checked, so anyone can make one with any password).
 * A code-step failure, with or without a reason, needs the right password, so it always alerts (E2 re-review
 * MED-A); the code-step lockout already caps how many there can be. `auth.admin_ip_denied` keeps its own dedup.
 */
export const BREAK_GLASS_FAILURE_ALERT_WINDOW_SEC = 15 * 60;
export const breakGlassFailureAlertKey = (userId: string): string =>
  `break-glass:failure-alert:${userId}`;
const foldedKey = (userId: string): string => `break-glass:failure-folded:${userId}`;
const FOLDED_TTL_SEC = 7 * 24 * 60 * 60;

/** Whether this failure sends the alert, and how many earlier failures it reports as folded. */
async function failureAlertDue(userId: string): Promise<{ due: boolean; folded: number }> {
  try {
    const redis = limiterRedis();
    const first =
      (await redis.set(
        breakGlassFailureAlertKey(userId),
        "1",
        "EX",
        BREAK_GLASS_FAILURE_ALERT_WINDOW_SEC,
        "NX",
      )) === "OK";
    if (!first) {
      await redis.multi().incr(foldedKey(userId)).expire(foldedKey(userId), FOLDED_TTL_SEC).exec();
      return { due: false, folded: 0 };
    }
    return { due: true, folded: Number((await redis.getdel(foldedKey(userId))) ?? 0) || 0 };
  } catch (err) {
    log().warn({ err }, "break-glass failure alert window unavailable: alerting");
    return { due: true, folded: 0 };
  }
}

/** A wrong password or code for the break-glass account: the failed sign-in's audit row, and the alert (MED-4). */
export async function recordBreakGlassFailure(
  input: { userId: string; ip: string; factor: string; reason?: string | undefined },
  outbox: BreakGlassOutbox = writeOutbox,
): Promise<void> {
  const meta = {
    factor: input.factor,
    role: "admin",
    breakGlass: true,
    ...(input.reason ? { reason: input.reason } : {}),
  };
  const windowed = input.factor === "password";
  const alert = windowed ? await failureAlertDue(input.userId) : { due: true, folded: 0 };
  try {
    await transaction(BREAK_GLASS, async (tx) => {
      await recordAudit(tx, {
        actorId: null,
        actorRole: "system",
        action: "auth.sign_in_failed",
        entity: "user",
        entityId: input.userId,
        meta,
        ip: input.ip,
      });
      if (!alert.due) return;
      await outbox(
        BREAK_GLASS,
        tx,
        "email",
        "ops-alert",
        alertPayload(
          "auth.break_glass_failed",
          {
            userId: input.userId,
            factor: input.factor,
            ipHash: hashIp(input.ip),
            ...(input.reason ? { reason: input.reason } : {}),
          },
          alert.folded,
        ),
      );
    });
  } catch (err) {
    // The alert wasn't written: free the window so the next failure alerts (best effort).
    if (alert.due) {
      await limiterRedis()
        .del(breakGlassFailureAlertKey(input.userId))
        .catch(() => undefined);
    }
    throw err;
  }
}
