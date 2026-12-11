import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { playerDayId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  featureFlags,
  fraudFlags,
  gamePlatformSettings,
  gameSessions,
  outbox,
} from "@/server/db/schema";
import { checkGameScorePattern } from "@/server/jobs/fraud-game-score";
import { createAlerter } from "@/server/ops/alerts";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { type ScoreClaim, submitGameScore } from "@/server/services/game";
import { makeCustomerProfile, makeUser } from "@/server/testing/factories";
import { type Aim, recordGame } from "../support/game-plays";
import { clearOfUkMidnight, todayAgo } from "../support/uk-clock";

/**
 * [P4-08] rule 8, `game_score_pattern` (plan §2; P4-07 DECISIONS "owner P4-08"): a scored game whose perfect drops are
 * more than 0.8 of at least 25 drops. The submit that scores it writes `fraud:game-score-check { sessionId }` (only when
 * the pattern holds; the job re-reads the session under the player's scope), and the job records one flag per player
 * and UK day, separate from `game_score_implausible`. A scored game is never refused for it.
 */

const MIN = 60_000;
const quiet = () => ({
  alerter: createAlerter({
    redis: limiterRedis,
    send: async () => {},
    windowMs: 1,
    keyPrefix: `t-${newId()}`,
  }),
});

beforeAll(() => clearOfUkMidnight(), 3 * MIN);

beforeEach(async () => {
  await db()
    .insert(featureFlags)
    .values({ key: "game_paused", enabled: false, description: "test" })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: false } });
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
});

async function player() {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }) };
}

/** A practice session started 20 minutes ago (written as the owner; the guard sets the UK day). */
async function openSession(userId: string) {
  const [row] = await db()
    .insert(gameSessions)
    .values({
      userId,
      shopId: null,
      membershipId: null,
      startedAt: new Date(Date.now() - todayAgo(20 * MIN)),
      ukDay: "2000-01-01",
      weekStart: "2000-01-01",
      eligible: false,
    })
    .returning();
  if (!row) throw new Error("no session");
  return row;
}

const play = async (p: Awaited<ReturnType<typeof player>>, aims: Aim[]) => {
  const s = await openSession(p.id);
  const g = recordGame(s.seed, aims, { minMs: 400 });
  const claim: ScoreClaim = { sessionId: s.id, seed: s.seed, score: g.score, drops: g.drops };
  const answer = await transaction(p.scope, (tx) => submitGameScore(p.scope, claim, tx));
  return { session: s, answer, game: g };
};

const checks = (sessionId: string) =>
  db()
    .select({ payload: outbox.payload })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "fraud"),
        eq(outbox.jobName, "game-score-check"),
        sql`${outbox.payload} -> 'data' ->> 'sessionId' = ${sessionId}`,
      ),
    );

const PERFECT_RUN: Aim[] = [...Array<Aim>(25).fill("perfect"), "over"];

describe("[P4-08] rule 8: game score pattern", () => {
  it("[P4-08] 25 perfect drops of 26: scored, a check row ({ sessionId } only), one medium flag per player and day", async () => {
    const p = await player();
    const { session, answer, game } = await play(p, PERFECT_RUN);
    expect(answer).toMatchObject({ status: "scored" });
    expect(game.drops).toHaveLength(26);
    const rows = await checks(session.id);
    expect(rows).toHaveLength(1);
    expect((rows[0]?.payload as { data: unknown }).data).toEqual({ sessionId: session.id });

    await checkGameScorePattern({ sessionId: session.id }, p.scope, quiet());
    await checkGameScorePattern({ sessionId: session.id }, p.scope, quiet());
    const [scored] = await db().select().from(gameSessions).where(eq(gameSessions.id, session.id));
    const entityId = playerDayId(p.id, scored?.ukDay ?? "");
    const flags = await db()
      .select()
      .from(fraudFlags)
      .where(
        and(eq(fraudFlags.rule, FRAUD_RULES.gameScorePattern), eq(fraudFlags.entityId, entityId)),
      );
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      entity: "game_player_day",
      severity: "medium",
      subjectUserId: p.id,
      details: {
        userId: p.id,
        ukDay: scored?.ukDay,
        sessionId: session.id,
        perfects: 25,
        drops: 26,
        score: 25,
      },
    });
  });

  it("[P4-08] an ordinary game (ratio ≤ 0.8 or fewer than 25 drops) writes no check and raises no flag", async () => {
    const p = await player();
    const { session, answer } = await play(p, ["perfect", "cut", "perfect", "perfect", "over"]);
    expect(answer).toMatchObject({ status: "scored" });
    expect(await checks(session.id)).toEqual([]);
    // Even when asked, the job re-reads the session and finds nothing to flag.
    expect(await checkGameScorePattern({ sessionId: session.id }, p.scope, quiet())).toEqual({
      flagged: false,
    });
  });

  it("[P4-08] another player's scope can't check a session it doesn't own", async () => {
    const p = await player();
    const q = await player();
    const { session } = await play(p, PERFECT_RUN);
    expect(await checkGameScorePattern({ sessionId: session.id }, q.scope, quiet())).toEqual({
      skipped: "not-visible",
    });
  });
});
