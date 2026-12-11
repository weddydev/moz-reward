import "server-only";
import { playerDayId } from "@/lib/fraud/entity";
import { FRAUD_RULES, implausibleGamePattern } from "@/lib/fraud/rules";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readOwnScoredPattern } from "@/server/repos/game";
import { alertFlags, type FraudJobDeps, recordFlags } from "./fraud-flags";

const FLAG_SCOPE = systemScope("worker: record a game score pattern fraud flag");

/**
 * `fraud:game-score-check` (P4-08 rule 8, plan §2; P4-07 DECISIONS "owner P4-08"): the submit that scored a game whose
 * perfect drops were more than 0.8 of at least 25 drops wrote this row. The job re-reads the session under the
 * player's own scope (the player comes from the scope, never the payload; another player's session reads as not
 * visible), re-checks the pattern and records one `game_score_pattern` flag per player and UK day (its own rule, so
 * separate from `game_score_implausible`). The score stands either way: no flag acts on its own.
 */
export async function checkGameScorePattern(
  payload: { sessionId: string },
  scope: TenantScope,
  deps: FraudJobDeps = {},
): Promise<{ flagged: boolean } | { skipped: "not-visible" }> {
  const game =
    scope.kind === "customer" ? await readOwnScoredPattern(scope, payload.sessionId) : null;
  if (!game || scope.kind !== "customer") return { skipped: "not-visible" };
  if (!implausibleGamePattern(game)) return { flagged: false };
  const flag = {
    rule: FRAUD_RULES.gameScorePattern,
    entity: "game_player_day" as const,
    entityId: playerDayId(scope.userId, game.ukDay),
    details: {
      userId: scope.userId,
      ukDay: game.ukDay,
      sessionId: payload.sessionId,
      perfects: game.perfects,
      drops: game.drops,
      score: game.score,
    },
  };
  const created = await transaction(FLAG_SCOPE, (tx) =>
    recordFlags(
      FLAG_SCOPE,
      [flag],
      {
        audit: (f) => ({
          action: "fraud_flag.raise_game",
          entity: "game_player_day",
          entityId: f.entityId,
          meta: { rule: f.rule },
        }),
      },
      tx,
    ),
  );
  await alertFlags(FLAG_SCOPE, [flag], deps);
  if (created.length > 0)
    log().warn({ userId: scope.userId, ukDay: game.ukDay }, "fraud flag: game score pattern");
  return { flagged: true };
}
