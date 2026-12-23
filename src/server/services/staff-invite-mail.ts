import "server-only";
import { inviteUrl } from "@/lib/staff-invite";
import type { ShopScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readInvite, readInviteSender, rotateInviteToken } from "@/server/repos/staff";
import { newInviteToken } from "@/server/security/invite-token";
import { audit } from "./audit";

/*
 * Kept apart from services/staff.ts on purpose: the worker imports this, and staff.ts reaches the identity layer
 * (step-up → password hashing, a native module the worker bundle must not load; worker-process test).
 */

/**
 * Job `email:staff-invite` (P2-11): an invite whose mail was over the day's budget. Runs as the owner who invited
 * (the outbox row's scope, RLS). Still open → a fresh token (the old one was never mailed), then the mail; over
 * the budget again → parked to the next UK day. Accepted, revoked or gone → nothing to send.
 */
export async function sendQueuedInvite(scope: ShopScope, inviteId: string): Promise<void> {
  const existing = await readInvite(scope, inviteId);
  if (!existing || existing.kind !== "join" || existing.acceptedAt || existing.revokedAt) {
    log().info({ shopId: scope.shopId, inviteId }, "queued staff invite skipped: no longer open");
    return;
  }
  await sendTemplateFromJob("staff-invite", existing.email, async () => {
    const { token, hash } = newInviteToken();
    const row = await transaction(scope, async (tx) => {
      const rotated = await rotateInviteToken(scope, inviteId, hash, tx);
      if (rotated) {
        await audit(tx, {
          actor: scope,
          action: "staff.invite_sent_later",
          entity: "staff_invite",
          entityId: rotated.id,
          meta: { sendCount: rotated.sendCount },
        });
      }
      return rotated;
    });
    if (!row) throw new AppError("NOT_FOUND"); // closed in between: the job's retry finds it closed and stops
    const sender = await readInviteSender(scope);
    return {
      url: inviteUrl(env().APP_URL, token),
      shopName: sender.shopName,
      inviterName: sender.inviterName,
      role: row.role,
    };
  });
}
