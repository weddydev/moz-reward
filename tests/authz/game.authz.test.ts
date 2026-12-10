import { and, eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import {
  loadGameBoardAction,
  saveGameRewardSettingsAction,
  setBoardOptInAction,
  startGameAction,
  submitGameScoreAction,
} from "@/features/game/actions";
import type { Principal } from "@/server/authz/policies";
import { runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { gamePlatformSettings, gameRewardSettings, memberships, users } from "@/server/db/schema";
import { limiterRedis, ratelimitRedis } from "@/server/security/rate-limit";
import { makeMembership, makeProgramme } from "@/server/testing/factories";
import { authzMatrix, type Role, type World, world } from "./harness";

// Stack the Gold (P4-07). Playing, sending a score and the board switch: any signed-in account acts on its own
// game only (staff and admins can be customers too, PRODUCT §2); the user always comes from the session. The board:
// current members of the shop only (here the customer, made a member of shop A); everyone else FORBIDDEN, cross-shop
// included. The reward settings: shop A's owner only (whoever edits the loyalty programme today).
const SIGNED_IN: Role[] = [
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
];

const userOf = (p: Principal | null): string => {
  if (!p) throw new Error("no principal");
  return p.userId;
};

/** The customer is a current member of shop A (once per world). */
async function customerJoinsA(w: World): Promise<string> {
  const userId = userOf(w.principals.customer);
  const [existing] = await db()
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.shopId, w.shopA.id)));
  return existing?.id ?? (await makeMembership(userId, w.shopA.id)).id;
}

beforeEach(async () => {
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
});

authzMatrix("startGameAction", {
  allow: SIGNED_IN,
  run: async () => startGameAction({ shopId: null }),
});

authzMatrix("submitGameScoreAction", {
  allow: SIGNED_IN,
  // An id the server didn't issue: the answer is the generic "unverified" (ok), never another player's game.
  run: async () =>
    submitGameScoreAction({ sessionId: crypto.randomUUID(), seed: 1, score: 1, drops: [400, 400] }),
});

authzMatrix("setBoardOptInAction", {
  allow: SIGNED_IN,
  run: async () => setBoardOptInAction({ optIn: false }),
});

authzMatrix("loadGameBoardAction", {
  allow: ["customer"],
  run: async (w) => {
    await customerJoinsA(w);
    return loadGameBoardAction({ shopId: w.shopA.id });
  },
});

let threshold = 20;
authzMatrix("saveGameRewardSettingsAction", {
  allow: ["owner_own_shop"],
  run: async (w) => {
    threshold += 1; // a new value each run, so every allowed run really saves
    return saveGameRewardSettingsAction({
      shopId: w.shopA.id,
      enabled: true,
      threshold,
      bonusGold: 10,
    });
  },
});

it("[P4-07] cross-shop and cross-user: a member of shop A can't play for or read shop B; an owner can't save shop B; a userId in the input is refused", async () => {
  const w = await world();
  await customerJoinsA(w);
  const asCustomer = <T>(run: () => Promise<T>) => runAsPrincipal(w.principals.customer, run);
  expect(await asCustomer(() => startGameAction({ shopId: w.shopB.id }))).toMatchObject({
    ok: false,
    error: { code: "FORBIDDEN" },
  });
  expect(await asCustomer(() => loadGameBoardAction({ shopId: w.shopB.id }))).toMatchObject({
    ok: false,
    error: { code: "FORBIDDEN" },
  });
  expect(
    await runAsPrincipal(w.principals.owner_own_shop, () =>
      saveGameRewardSettingsAction({
        shopId: w.shopB.id,
        enabled: true,
        threshold: 20,
        bonusGold: 10,
      }),
    ),
  ).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  const [bSettings] = await db()
    .select()
    .from(gameRewardSettings)
    .where(eq(gameRewardSettings.shopId, w.shopB.id));
  expect(bSettings).toBeUndefined();
  expect(
    await asCustomer(() =>
      startGameAction({ shopId: null, userId: userOf(w.principals.staff_own_shop) }),
    ),
  ).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  // A rewarded start at shop A works for its member (the shop has a programme; rewards are off by default).
  await makeProgramme(w.shopA.id, 1_000).catch(() => undefined);
  expect(await asCustomer(() => startGameAction({ shopId: w.shopA.id }))).toMatchObject({
    ok: true,
    data: { eligible: false },
  });
});

it("[P4-07] a blocked account starts nothing (the database refuses it even with a live principal)", async () => {
  const w = await world();
  const userId = userOf(w.principals.customer);
  await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, userId));
  try {
    const res = await runAsPrincipal(w.principals.customer, () =>
      startGameAction({ shopId: null }),
    );
    expect(res).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  } finally {
    await db().update(users).set({ blockedAt: null }).where(eq(users.id, userId));
  }
});

it("[P4-07] Redis down: start, submit and the board switch fail closed (503); the board read fails open", async () => {
  const w = await world();
  await customerJoinsA(w);
  for (const redis of [limiterRedis(), ratelimitRedis()])
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("redis down"));
  try {
    const asCustomer = <T>(run: () => Promise<T>) => runAsPrincipal(w.principals.customer, run);
    for (const res of [
      await asCustomer(() => startGameAction({ shopId: null })),
      await asCustomer(() =>
        submitGameScoreAction({ sessionId: crypto.randomUUID(), seed: 1, score: 1, drops: [400] }),
      ),
      await asCustomer(() => setBoardOptInAction({ optIn: true })),
    ])
      expect(res).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await asCustomer(() => loadGameBoardAction({ shopId: w.shopA.id }))).toMatchObject({
      ok: true,
    });
  } finally {
    vi.restoreAllMocks();
  }
});
