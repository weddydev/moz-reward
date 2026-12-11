import { type APIRequestContext, type Page } from "@playwright/test";
import {
  clearAnimations,
  describeAnimations,
  moves,
  recordAnimations,
  started,
} from "./support/animations";
import { expectNothingCovers } from "./support/occlusion";
import { expect, test, testApiHeaders } from "./support/test";

// P4-07 Stack the Gold rewards and the weekly leaderboard on the production build: the start screen's reward line
// and rank (C-306), opt-in on the board, a rewarded game over the threshold ("+10 gold on its way"), the player's
// row on the board, other players' names as the opt-in and 18+ rules say, a forged score refused with the one
// generic line, reduced motion, and the layout at 320, 390 and 1440 (.artifacts/screens/P4-07).

type GameWindow = {
  __mozGame?: {
    state: () => { drops: number; phase: "playing" | "over" };
    running: () => boolean;
    aim: (to: "perfect" | "miss") => void;
  };
};

async function post(request: APIRequestContext, action: string, data: unknown): Promise<unknown> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

/** A joined shop with rewards on (reach 5 for +10 gold) and three other players this week. */
async function rewardShop(request: APIRequestContext, userId: string, name: string) {
  const { shopId } = (await post(request, "shop", {
    status: "active",
    name,
    memberUserId: userId,
  })) as { shopId: string };
  await post(request, "game-rewards", { shopId, enabled: true, threshold: 5, bonusGold: 10 });
  // 18+ and opted in: "Sam T."; opted out: never listed; not 18+ confirmed: a handle, never the name.
  await post(request, "game-board-player", {
    shopId,
    fullName: "Sam Taylor",
    adult: true,
    optIn: true,
    score: 40,
  });
  await post(request, "game-board-player", {
    shopId,
    fullName: "Priya Shah",
    adult: true,
    optIn: false,
    score: 50,
  });
  await post(request, "game-board-player", {
    shopId,
    fullName: "Kit Young",
    adult: false,
    optIn: true,
    score: 3,
  });
  return shopId;
}

async function openGameFor(page: Page, shop: string): Promise<void> {
  await page.goto("/game");
  await expect(page.getByTestId("game-play")).toBeEnabled();
  await page.getByRole("button", { name: shop, exact: true }).click();
  await expect(page.getByTestId("game-play")).toHaveText(`Play for ${shop}`);
}

/**
 * One real tap after the bar is held where `to` says, at a human pace: the test hook puts each drop about a second
 * after its bar spawned, and the server refuses a game whose drops add up to more than the real time it took
 * (plausibility "wall clock"), so the test waits that long first.
 */
async function tap(page: Page, to: "perfect" | "miss"): Promise<void> {
  await page.waitForTimeout(to === "miss" ? 1_800 : 1_100);
  const before = await page.evaluate(
    () => (window as unknown as GameWindow).__mozGame?.state().drops ?? 0,
  );
  await page.evaluate((aim) => (window as unknown as GameWindow).__mozGame?.aim(aim), to);
  await page.getByTestId("game-surface").click({ position: { x: 40, y: 200 } });
  await page.waitForFunction(
    (n) => ((window as unknown as GameWindow).__mozGame?.state().drops ?? 0) > n,
    before,
  );
}

/** Game over at rest: the score's count-up has reached the score the screen reader copy holds (P4-B close D5). */
const countedUp = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByTestId("game-final")
        .evaluate(
          (el) =>
            el.querySelector("span")?.textContent ===
            el.querySelector(".sr-only")?.textContent.split(" ")[0],
        ),
    )
    .toBe(true);

async function playScore(page: Page, score: number): Promise<void> {
  await page.getByTestId("game-play").click();
  await page.waitForFunction(() => (window as unknown as GameWindow).__mozGame?.running() === true);
  for (let i = 0; i < score; i += 1) await tap(page, "perfect");
  await tap(page, "miss");
  // Frame-starved Linux WebKit needs up to ~18 s for the 900 ms fall (KI-10).
  await expect(page.getByTestId("game-over")).toBeVisible({ timeout: 30_000 });
}

test("[P4-07] rewarded play end to end: reward line before play, opt in, +10 gold on its way, the board row and the rank on the start screen (C-306)", async ({
  page,
  request,
  signInAs,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("customer");
  const shopId = await rewardShop(request, me.userId, "Rio Café");

  await openGameFor(page, "Rio Café");
  await expect(page.getByTestId("game-reward")).toHaveText(
    "Stack 5 bars for +10 gold at Rio Café (once a day) · 10 rewarded plays left today",
  );
  await expect(page.getByTestId("game-rank")).toHaveText("Join the leaderboard to see your rank");

  // The board: opted-in players only, 18+ by first name + initial, everyone else by handle; the caller off it.
  await page.getByTestId("game-board-link").click();
  await expect(page).toHaveURL(`/game/leaderboard?shop=${shopId}`);
  const rows = page.getByTestId("board-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveText(/^#1Sam T\.40$/);
  await expect(rows.nth(1)).toHaveText(/^#2Stacker \d{4}3$/);
  await expect(page.getByTestId("game-board")).not.toContainText("Priya");
  await expect(page.getByTestId("game-board")).not.toContainText("Kit");
  await expect(page.getByTestId("game-board")).not.toContainText("Taylor");
  await expect(page.getByTestId("game-board-hidden")).toBeVisible();
  const optIn = page.getByRole("switch", { name: "Show me on leaderboards" });
  await expect(optIn).toHaveAttribute("aria-checked", "false");
  await expect(optIn).toBeEnabled();
  await optIn.click();
  await expect(page.getByTestId("game-board-said")).toHaveText("You're on the leaderboard.");
  await expect(optIn).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("game-board-hidden")).toBeHidden();

  // A rewarded game over the threshold.
  await page.getByTestId("game-board-play").click();
  await expect(page).toHaveURL("/game");
  await page.getByRole("button", { name: "Rio Café", exact: true }).click();
  await expect(page.getByTestId("game-rank")).toHaveText("No score this week at Rio Café yet");
  await playScore(page, 5);
  await expect(page.getByTestId("game-final")).toContainText("5");
  await expect(page.getByTestId("game-reward")).toHaveText("+10 gold on its way");
  await expect(page.getByTestId("game-rank")).toHaveText("#2 this week at Rio Café");
  await expect(page.getByTestId("game-next")).toHaveText(
    "Next game is for the board: today's bonus at Rio Café is already earned",
  );

  // The player's own row on the board, marked; the rank on the start screen (C-306).
  await page.getByTestId("game-board-link").click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveText(/^#2Stacker \d{4}You5$/);
  await expect(rows.nth(1)).toHaveAttribute("data-mine", "");
  await openGameFor(page, "Rio Café");
  await expect(page.getByTestId("game-rank")).toHaveText("#2 this week at Rio Café");
  await expect(page.getByTestId("game-reward")).toHaveText(
    "Today's bonus at Rio Café is earned: this one is for the board",
  );

  // Off again: off the board at once.
  await page.goto(`/game/leaderboard?shop=${shopId}`);
  await optIn.click();
  await expect(page.getByTestId("game-board-said")).toHaveText("You're off the leaderboard.");
  await expect(rows).toHaveCount(2);
  await expect(page.locator("[data-mine]")).toHaveCount(0);
});

test("[P4-07] a forged score is refused with the one generic line, and nothing is rewarded", async ({
  page,
  request,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  await rewardShop(request, me.userId, "Forge Café");
  // The score in the sent body is raised on its way to the server (a forged claim).
  await page.route("**/game", async (route) => {
    const req = route.request();
    const body = req.postData();
    if (req.method() !== "POST" || !req.headers()["next-action"] || !body?.includes('"drops"')) {
      await route.continue();
      return;
    }
    const args = JSON.parse(body) as [{ score: number }];
    args[0].score += 20;
    await route.continue({ postData: JSON.stringify(args) });
  });
  await openGameFor(page, "Forge Café");
  await playScore(page, 1);
  await expect(page.getByTestId("game-reward")).toHaveText("We couldn't verify this score");
  await expect(page.getByTestId("game-rank")).toBeHidden();
  await expect(page.getByTestId("game-over")).not.toContainText("gold on its way");
});

test("[P4-07] reduced motion: the opt-in switch changes with nothing that moves (no roll or sparks)", async ({
  page,
  request,
  signInAs,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordAnimations(page);
  const me = await signInAs("customer");
  const shopId = await rewardShop(request, me.userId, "Calm Café");
  await page.goto(`/game/leaderboard?shop=${shopId}`);
  await expect(page.locator("html")).toHaveClass(/(^|\s)rm(\s|$)/);
  const optIn = page.getByRole("switch", { name: "Show me on leaderboards" });
  await expect(optIn).toBeEnabled();
  await clearAnimations(page);
  await optIn.click();
  await expect(optIn).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("game-board-said")).toHaveText("You're on the leaderboard.");
  // DESIGN §7.2: fades only. A script animation that moves counts at any length; a CSS one from 1 ms (the
  // reduced-motion rule shortens every CSS animation to 0.001 ms).
  const moving = (await started(page)).filter(
    (a) => moves(a) && (a.source === "script" || a.timing.duration + a.timing.delay >= 1),
  );
  expect(describeAnimations(moving), "animations that move under reduced motion").toBe("");
});

for (const size of [
  { width: 320, height: 640 },
  { width: 320, height: 720 },
  // An iPhone 14's page area under Safari's bars.
  { width: 390, height: 664 },
  { width: 1440, height: 900 },
]) {
  const at = `${String(size.width)}x${String(size.height)}`;
  test(`[P4-07] at ${at}: no sideways scroll; buttons ≥ 44 px (in the lower half of the game on phones, none under the dock); start, rewarded game over and board (screens)`, async ({
    page,
    request,
    signInAs,
    shoot,
  }) => {
    test.skip(test.info().project.name !== "chromium", "inspection screens: one browser is enough");
    test.setTimeout(120_000);
    const me = await signInAs("customer");
    const shopId = await rewardShop(request, me.userId, "Thumb Café");
    await page.setViewportSize(size);
    const check = async (panel: string, lowerHalf: boolean): Promise<void> => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${panel} at ${String(size.width)}`).toBeLessThanOrEqual(0);
      if (size.width > 390) return;
      for (const control of await page
        .getByTestId(panel)
        .locator("button:visible, a:visible")
        .all()) {
        // The switch's target is its whole row (the button's ::after covers `.m-trow`).
        const isSwitch = (await control.getAttribute("role")) === "switch";
        const b = isSwitch
          ? control.locator("xpath=ancestor::div[contains(@class,'m-trow')][1]")
          : control;
        const box = await b.boundingBox();
        expect(box, `${panel} control`).not.toBeNull();
        if (!box) continue;
        const hit44 = await b.evaluate((el) => el.classList.contains("hit-44"));
        expect(box.height).toBeGreaterThanOrEqual(hit44 ? 40 : 44);
        expect(box.width).toBeGreaterThanOrEqual(44);
        if (lowerHalf) expect(box.y + box.height / 2).toBeGreaterThan(size.height / 2);
      }
      // The game's screens fit above the dock and its Scan coin before scrolling (P4-B close Q3/D11).
      if (lowerHalf) await expectNothingCovers(page.getByTestId(panel));
    };
    await page.goto(`/game/leaderboard?shop=${shopId}`);
    await page.getByRole("switch", { name: "Show me on leaderboards" }).click();
    await expect(page.getByTestId("game-board-said")).toHaveText("You're on the leaderboard.");
    await openGameFor(page, "Thumb Café");
    await check("game-start", true);
    await shoot(`start-${at}`, { fullPage: false });
    await playScore(page, 5);
    await expect(page.getByTestId("game-reward")).toHaveText("+10 gold on its way");
    await check("game-over", true);
    await countedUp(page);
    await shoot(`over-${at}`, { fullPage: false });
    await page.getByTestId("game-board-link").click();
    await expect(page.getByTestId("board-row")).toHaveCount(3);
    await check("game-board", false);
    await shoot(`board-${at}`, { fullPage: true });
  });
}
