import "server-only";
import { authScope } from "@/server/authz/scope";
import { writeOutbox } from "@/server/jobs/outbox";
import type { AlertKind } from "@/server/ops/alert-kinds";
import { transaction } from "@/server/repos/_base";
import { hashIp, recordAudit } from "@/server/services/audit";

/**
 * P5-07 (plan docs/plans/p5-07.md row 7; design check MED-9): the sealed break-glass owner's alerts. Every sign-in
 * writes its audit row **and** an `email:ops-alert` outbox row in one transaction, so the alert can't be lost
 * between them: if that write fails the sign-in is refused (the caller throws). The outbox row bypasses the
 * deduplicating alerter (each event is its own email to both developers) and the relay delivers it within its
 * first pass, retried by the queue while the mail transport is down. Failed attempts (password or code) alert the
 * same way. Ids and hashes only: no email address, no raw IP.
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

function alertPayload(kind: AlertKind, detail: Record<string, unknown>) {
  return {
    kind,
    category: "security" as const,
    suppressed: 0,
    summary: false,
    at: new Date().toISOString(),
    detail,
  };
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

/** A wrong password or code for the break-glass account: the failed sign-in's audit row + a critical alert. */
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
    await outbox(
      BREAK_GLASS,
      tx,
      "email",
      "ops-alert",
      alertPayload("auth.break_glass_failed", {
        userId: input.userId,
        factor: input.factor,
        ipHash: hashIp(input.ip),
        ...(input.reason ? { reason: input.reason } : {}),
      }),
    );
  });
}
