"use server";

import { z } from "zod";
import { PLAY } from "@/lib/game/plausibility";
import { GAME_LIMITS } from "@/lib/game/rewards";
import type { GameRewardSettings } from "@/lib/game/rewards";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import { gameRulesProblem } from "@/server/services/flags";
import {
  type GameBoard,
  loadGameBoard,
  saveGameRewardSettings,
  setBoardOptIn,
  type StartedGame,
  startGameSession,
  type SubmitAnswer,
  submitGameScore,
} from "@/server/services/game";

/**
 * Stack the Gold server actions (P4-07, PRODUCT §12; plan docs/plans/p4-07.md §3–§5). Rate limits are SECURITY §6's
 * rows, each stated here: start and submit 60 / h / user, the opt-in 30 / 10 min / user (all fail closed: the client
 * offers offline practice or keeps the body for one retry), the board 120 / min / user (fails open: a member-scoped
 * read), the shop's settings the Loyalty settings limit (30 / h, closed).
 */

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** Any signed-in account plays as a customer (staff and admins can be customers too, PRODUCT §2). */
const asPlayer = async (_input: unknown, p: Parameters<typeof requireCustomer>[0]) => ({
  scope: await requireCustomer(p),
  // Active team roles: the service never asks for a reward at a shop whose team the caller is on (MUST 3).
  staffShopIds: (p?.shopRoles ?? []).map((r) => r.shopId),
});

/** Starts a game: practice (`shopId` null) or for a joined shop (rewarded when the shop and the day allow). */
export const startGameAction = defineAction({
  name: "game.start",
  input: z.object({ shopId: uuid.nullable() }).strict(),
  authorize: asPlayer,
  rateLimit: { max: 60, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, ctx, { tx }): Promise<StartedGame> => {
    if (!tx) throw new Error("game.start runs in a transaction");
    return startGameSession(
      ctx.scope,
      { shopId: input.shopId, staffShopIds: ctx.staffShopIds },
      tx,
    );
  },
});

/**
 * Sends a finished game: the session, its seed, the claimed score and the `sinceSpawn` of each drop. The zod bounds
 * are the body limit (≤ 2001 drops ≈ 50 KB of JSON, under Next's 1 MB action default; design check SHOULD 11).
 */
export const submitGameScoreAction = defineAction({
  name: "game.submit",
  input: z
    .object({
      sessionId: uuid,
      seed: z.int().min(-2_147_483_648).max(2_147_483_647),
      score: z.int().min(0).max(PLAY.maxScore),
      drops: z.array(z.number().min(0).max(PLAY.maxDropMs)).min(1).max(PLAY.maxDrops),
    })
    .strict(),
  authorize: async (_input, p) => requireCustomer(p),
  rateLimit: { max: 60, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }): Promise<SubmitAnswer> => {
    if (!tx) throw new Error("game.submit runs in a transaction");
    return submitGameScore(scope, input, tx);
  },
});

/** "Show me on leaderboards": the caller's own switch (off by default; audited when it changes). */
export const setBoardOptInAction = defineAction({
  name: "game.board-opt-in",
  input: z.object({ optIn: z.boolean() }).strict(),
  authorize: async (_input, p) => requireCustomer(p),
  rateLimit: { max: 30, windowSec: 10 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }): Promise<{ optedIn: boolean; handle: number }> => {
    if (!tx) throw new Error("game.board-opt-in runs in a transaction");
    return setBoardOptIn(scope, input.optIn, tx);
  },
});

/** A joined shop's weekly board (current members only; another shop → FORBIDDEN). */
export const loadGameBoardAction = defineAction({
  name: "game.board",
  input: z.object({ shopId: uuid }).strict(),
  authorize: async (_input, p) => requireCustomer(p),
  rateLimit: { max: 120, windowSec: 60, failMode: "open" },
  handler: async (input, scope): Promise<GameBoard> => loadGameBoard(scope, input.shopId),
});

const whole = (min: number, max: number) => z.int().min(min).max(max);

/**
 * Loyalty programme → Stack the Gold rewards → Save (owner: whoever edits the programme today; read-only while the
 * plan pauses edits). The static bounds here, the platform's in the service, the database's CHECKs last.
 */
export const saveGameRewardSettingsAction = defineAction({
  name: "game.reward-settings.save",
  input: z
    .object({
      shopId: uuid,
      enabled: z.boolean(),
      threshold: whole(GAME_LIMITS.threshold.min, GAME_LIMITS.threshold.max),
      bonusGold: whole(GAME_LIMITS.bonusMaxGold.min, GAME_LIMITS.bonusMaxGold.max),
    })
    .strict(),
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner"], p),
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }): Promise<GameRewardSettings> => {
    if (!tx) throw new Error("game.reward-settings.save runs in a transaction");
    // P5-05 (C-308): in production, rewards stay off until the Game Rules page is live and signed off. Saving with
    // rewards off is always allowed.
    const rulesProblem = input.enabled ? gameRulesProblem() : null;
    if (rulesProblem) throw new AppError("CONFLICT", rulesProblem);
    return saveGameRewardSettings(
      scope,
      { enabled: input.enabled, threshold: input.threshold, bonusGold: input.bonusGold },
      tx,
    );
  },
});
