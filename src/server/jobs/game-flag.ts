import "server-only";
import { createHash } from "node:crypto";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { recordFraudFlag } from "@/server/repos/fraud";
import { readOwnGameSessionId } from "@/server/repos/game";
import { audit } from "@/server/services/audit";
import type { GameFlagReason } from "./registry";

/** The rule P4-08's monitor lists ("game scores failing plausibility"); the reason says which check refused it. */
export const GAME_FLAG_RULE = "game_score_implausible";

const FLAG_SCOPE = systemScope("worker: record a game score fraud flag");

/**
 * The flag's entity id for one player and UK day: a name-based UUID (sha-256, version 8) of both, so a burst of
 * forged bodies on one day is one open flag per rule (design check SHOULD 10). The details carry both in the clear.
 */
export function playerDayId(userId: string, ukDay: string): string {
  const h = createHash("sha256")
    .update(`game_player_day:${userId.toLowerCase()}:${ukDay}`)
    .digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x80;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

export type GameFlagPayload = {
  sessionId: string | null;
  ukDay: string;
  reason: GameFlagReason;
  score: number;
  gameMs: number;
  drops: number;
};

/**
 * `fraud:game-flag` (P4-07 plan §3): a refused score becomes a `game_score_implausible` flag for P4-08. Runs as the
 * player whose submit refused it: the player comes from that scope, never the payload, and a session id is kept only
 * when it is the player's own (so retention holds that session while the flag is open, SHOULD 9). Ids and numbers
 * only. One flag per player and UK day, however many refusals (the rest are logged).
 */
export async function flagGameScoreJob(
  payload: GameFlagPayload,
  scope: TenantScope,
): Promise<{ flagged: boolean } | { skipped: "not-a-customer" }> {
  if (scope.kind !== "customer") return { skipped: "not-a-customer" };
  const own = payload.sessionId ? await readOwnGameSessionId(scope, payload.sessionId) : null;
  const entityId = playerDayId(scope.userId, payload.ukDay);
  const details: Record<string, string | number> = {
    userId: scope.userId,
    ukDay: payload.ukDay,
    reason: payload.reason,
    score: payload.score,
    gameMs: payload.gameMs,
    drops: payload.drops,
    ...(own ? { sessionId: own } : {}),
  };
  const flagged = await transaction(FLAG_SCOPE, async (tx) => {
    const isNew = await recordFraudFlag(
      FLAG_SCOPE,
      { rule: GAME_FLAG_RULE, entity: "game_player_day", entityId, details },
      tx,
    );
    if (isNew) {
      await audit(tx, {
        actor: FLAG_SCOPE,
        action: "fraud_flag.raise_game",
        entity: "game_player_day",
        entityId,
        meta: { rule: GAME_FLAG_RULE, reason: payload.reason },
      });
    }
    return isNew;
  });
  log().warn(
    { userId: scope.userId, ukDay: payload.ukDay, reason: payload.reason, flagged },
    "game score refused",
  );
  return { flagged };
}
