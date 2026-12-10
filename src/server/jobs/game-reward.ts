import "server-only";
import { points } from "@/lib/brand";
import { replayGame } from "@/lib/game/replay";
import { payableBonus } from "@/lib/game/rewards";
import { applyAward, bonusAward, type MemberState } from "@/lib/loyalty/engine";
import { planAllows } from "@/lib/plan-state";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { publishRealtime } from "@/server/realtime/publish";
import { transaction } from "@/server/repos/_base";
import {
  type GameMembership,
  insertGameBonus,
  insertGameRewards,
  lockGameMembership,
  lockPendingReward,
  readGamePlatformSettings,
  rewardPartyFacts,
  settleGameReward,
  writeGameMembershipState,
} from "@/server/repos/game";
import { shopPlanGate } from "@/server/repos/plan-states";
import { programmeVersionsOf } from "@/server/repos/points-expiry";
import { isEnabled } from "@/server/services/flags";
import { effectiveStatusOf } from "@/server/services/plan-guard";

const PAY_SCOPE = systemScope("worker: pay or refuse a pending Stack the Gold bonus");

/** Why a pending bonus was refused (stored on the session; never shown to the player). */
export type GameRewardRefusal =
  | "left"
  | "rewards_off"
  | "shop_suspended"
  | "shop_closed"
  | "shop_pending"
  | "blocked"
  | "erased"
  | "staff"
  | "replay_mismatch"
  | "no_programme";

export type GameRewardResult =
  | { sessionId: string; paid: number; rewardIds: string[] }
  | { sessionId: string; refused: GameRewardRefusal }
  | { skipped: "not-pending" | "not-a-customer" };

const stateOf = (m: GameMembership): MemberState => ({
  progress: points(m.progressGold),
  ingotsCompleted: m.ingotsCompleted,
  ingotStartedAt: m.ingotStartedAt ?? m.joinedAt,
  milestonesReached: m.milestonesReached,
  shortfall: points(m.goldShortfall),
  tier: m.tier,
  streak: { weeks: m.streakWeeks, lastWeekStart: m.streakLastWeekStart },
});

/**
 * `game:reward-pay` (P4-07 plan §3 "Pay"). Runs as the player whose submit queued it: only their own pending
 * session is settled (the payload's id is never trusted alone). In one worker transaction, with the session and the
 * membership locked, everything is checked again at pay time: still a member; the `game_rewards` kill switch; the
 * shop's effective status allows game rewards (C-143: suspended or closed since the start → refused); not blocked,
 * erased or on the shop's team (MUST 3); the stored drops replay to the stored score, over at the last drop
 * (SHOULD 5). Then the `bonus_game` row (idempotency key per membership and UK day: a second run or an outbox replay
 * writes nothing), the member's progress and any reward it unlocks, and `paid`. A refusal writes no ledger row. The
 * amount is the start's snapshot, never above today's platform maximum (LOW 16).
 */
export async function payGameRewardJob(
  payload: { sessionId: string },
  scope: TenantScope,
  now: Date = new Date(),
): Promise<GameRewardResult> {
  if (scope.kind !== "customer") return { skipped: "not-a-customer" };
  const rewardsOn = await isEnabled("game_rewards");
  const result = await transaction(PAY_SCOPE, async (tx): Promise<GameRewardResult> => {
    const s = await lockPendingReward(
      PAY_SCOPE,
      { sessionId: payload.sessionId, userId: scope.userId },
      tx,
    );
    if (!s) return { skipped: "not-pending" };
    const refuse = async (reason: GameRewardRefusal): Promise<GameRewardResult> => {
      await settleGameReward(PAY_SCOPE, s.id, { refused: reason }, tx);
      return { sessionId: s.id, refused: reason };
    };
    const member = await lockGameMembership(PAY_SCOPE, s.membershipId, tx);
    if (!member || member.leftAt !== null || member.userId !== s.userId) return refuse("left");
    if (!rewardsOn) return refuse("rewards_off");
    const gate = await shopPlanGate(PAY_SCOPE, tx, s.shopId);
    if (!gate) return refuse("shop_closed");
    const status = effectiveStatusOf(gate, now);
    if (!planAllows("game-reward", status, { closedAt: gate.closedAt, now }))
      return refuse(
        status === "suspended"
          ? "shop_suspended"
          : status === "pending"
            ? "shop_pending"
            : "shop_closed",
      );
    const party = await rewardPartyFacts(PAY_SCOPE, { userId: s.userId, shopId: s.shopId }, tx);
    if (party.erased) return refuse("erased");
    if (party.blocked) return refuse("blocked");
    if (party.staff) return refuse("staff");
    const replay = replayGame(s.seed, s.drops);
    if (replay.badAt >= 0 || replay.overAt !== s.drops.length - 1 || replay.score !== s.score)
      return refuse("replay_mismatch");
    const versions = (await programmeVersionsOf(PAY_SCOPE, tx, [s.shopId])).get(s.shopId) ?? [];
    if (versions.length === 0) return refuse("no_programme");

    const platform = await readGamePlatformSettings(PAY_SCOPE, tx);
    const gold = payableBonus(s.bonusGold, platform.bonusMaxGold);
    const row = await insertGameBonus(
      PAY_SCOPE,
      { membershipId: s.membershipId, shopId: s.shopId, ukDay: s.ukDay, gold },
      tx,
    );
    let rewardIds: string[] = [];
    if (row.written) {
      const before = stateOf(member);
      const outcome = applyAward(before, bonusAward(points(gold), before.streak), versions, now);
      await writeGameMembershipState(
        PAY_SCOPE,
        member.id,
        {
          progressGold: outcome.state.progress,
          ingotsCompleted: outcome.state.ingotsCompleted,
          ingotStartedAt: outcome.state.ingotStartedAt,
          milestonesReached: [...outcome.state.milestonesReached],
          goldShortfall: outcome.state.shortfall,
          tier: outcome.state.tier,
          streakWeeks: outcome.state.streak.weeks,
          streakLastWeekStart: outcome.state.streak.lastWeekStart,
        },
        tx,
      );
      rewardIds = await insertGameRewards(
        PAY_SCOPE,
        {
          membershipId: member.id,
          shopId: s.shopId,
          rows: [
            ...outcome.milestones.map((m) => ({
              kind: "milestone" as const,
              label: m.reward,
              ingotNumber: m.ingotNumber,
              milestonePercent: m.percent,
              rewardsVersion: m.rewardsVersion,
              isMystery: m.isMystery,
            })),
            ...outcome.ingots.map((i) => ({
              kind: "main" as const,
              label: i.mainReward.text,
              ingotNumber: i.ingotNumber,
              milestonePercent: null,
              rewardsVersion: i.rewardsVersion,
              isMystery: false,
            })),
          ],
        },
        tx,
      );
      // The Wallet updates over SSE as for any award (no notification: none promised, plan §9.6).
      const target = [{ kind: "user" as const, id: s.userId }];
      await publishRealtime(PAY_SCOPE, tx, target, {
        type: "points_credited",
        data: { shopId: s.shopId },
      });
      for (const rewardId of rewardIds)
        await publishRealtime(PAY_SCOPE, tx, target, {
          type: "reward_unlocked",
          data: { shopId: s.shopId, rewardId },
        });
    }
    await settleGameReward(PAY_SCOPE, s.id, { paid: row.id }, tx);
    return { sessionId: s.id, paid: row.written ? gold : 0, rewardIds };
  });
  if ("refused" in result)
    log().info({ sessionId: result.sessionId, reason: result.refused }, "game bonus refused");
  return result;
}
