import { type APIRequestContext, type Page } from "@playwright/test";
import { trackRsc } from "./support/rsc";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";

// P4-07 the owner's Stack the Gold rewards card on the Loyalty programme page, on the production build: off by
// default, switched on with the suggested 20 / 10, a threshold over the platform's 200 refused on the page, saved
// (one audit row), back after a reload, and a member's start screen says the new reward before play. Another shop's
// settings can't be saved from this page (the action refuses; nothing is audited). Screenshots of the card at 1440
// and 320 (.artifacts/screens/P4-07). Bounds, plan states, audit from/to and staff refusal at the server:
// tests/integration/game-play.test.ts and tests/authz/game.authz.test.ts; staff get the page's 403
// (loyalty-settings.spec.ts).

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function post(request: APIRequestContext, action: string, data: unknown): Promise<unknown> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

async function auditCount(request: APIRequestContext, actorId: string): Promise<number> {
  const { count } = (await post(request, "audit-count", {
    action: "game_reward_settings.update",
    actorId,
  })) as { count: number };
  return count;
}

async function noHorizontalScroll(page: Page): Promise<void> {
  // Measured once settled: Linux WebKit can hold a resize's rendering update back for seconds (KI-318, KI-10).
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      { timeout: 15_000 },
    )
    .toBeLessThanOrEqual(0);
}

test("[P4-07] owner: game rewards switch on, save with an audit row, come back after a reload, and a member's start screen says them", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  // Two resizes, two shots, a save, a reload and a second browser context: on iphone14 each resize starves frames
  // for seconds (KI-10).
  test.setTimeout(90_000);
  const member = await newClientContext(browser, baseURL ?? "");
  try {
    const me = (await post(member.request, "session", { role: "customer" })) as { userId: string };
    const { shopId } = (await post(page.request, "shop", {
      status: "active",
      name: "Gold Owl Café",
      memberUserId: me.userId,
    })) as { shopId: string };
    // The E2E database is migrated, not seeded: the hook switches the `game_rewards` kill switch on and puts the
    // platform row in, as `db:seed` does (DECISIONS step E (7)); the shop's own row stays as a new shop's (off).
    await post(page.request, "game-rewards", {
      shopId,
      enabled: false,
      threshold: 20,
      bonusGold: 10,
    });
    const owner = await signInAs("owner", { shopId });

    await page.goto("/dashboard/loyalty");
    const card = page.getByTestId("game-reward-settings");
    await expect(card.getByRole("heading", { name: "Stack the Gold rewards" })).toBeVisible();
    const toggle = card.getByRole("switch", { name: "Game rewards" });
    await expect(toggle).not.toBeChecked();
    const save = card.getByTestId("game-reward-save");
    await expect(save).toBeDisabled();

    await toggle.click();
    const threshold = card.getByLabel("Score to reach");
    const bonus = card.getByLabel("Bonus gold");
    await expect(threshold).toHaveValue("20");
    await expect(bonus).toHaveValue("10");
    await threshold.fill("201");
    await save.click();
    await expect(card).toContainText("Choose a score from 5 to 200.");
    expect(await auditCount(page.request, owner.userId)).toBe(0);
    await threshold.fill("30");
    await bonus.fill("15");

    const rsc = trackRsc(page);
    const mark = rsc.mark();
    await save.click();
    await expect(toasts(page)).toContainText(
      "Game rewards saved. They apply to games started from now.",
    );
    // The router queues the refresh behind the action: wait for it before the reload (KI-52).
    await rsc.refreshed(mark);
    expect(await auditCount(page.request, owner.userId)).toBe(1);
    await page.reload();
    await expect(toggle).toBeChecked();
    await expect(threshold).toHaveValue("30");
    await expect(bonus).toHaveValue("15");
    await expect(save).toBeDisabled();
    // The shots come after the reload, clear of the switch's coin burst.
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await noHorizontalScroll(page);
      await card.scrollIntoViewIfNeeded();
      // Shot at rest: the tile's scroll-driven rise has ended (no transform left on the card or around it;
      // P4-B close D6).
      await expect
        .poll(
          () =>
            card.evaluate((el) => {
              for (let e: Element | null = el; e; e = e.parentElement) {
                const t = getComputedStyle(e).transform;
                if (t !== "none" && !new DOMMatrixReadOnly(t).isIdentity) return false;
              }
              return true;
            }),
          { timeout: 5_000 },
        )
        .toBe(true);
      await shoot(`game-reward-settings-${String(width)}`, { fullPage: false });
    }

    // The member's start screen says the new reward before play.
    const player = await member.newPage();
    await player.goto("/game");
    await expect(player.getByTestId("game-play")).toBeEnabled();
    await player.getByRole("button", { name: "Gold Owl Café", exact: true }).click();
    await expect(player.getByTestId("game-reward")).toHaveText(
      "Stack 30 bars for +15 gold at Gold Owl Café (once a day) · 10 rewarded plays left today",
    );
  } finally {
    await member.close();
  }
});

test("[P4-07] owner: another shop's game rewards can't be saved from this page (refused, nothing audited)", async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs("owner");
  const { shopId: other } = (await post(page.request, "shop", {
    status: "active",
    name: "Other Café",
  })) as { shopId: string };
  // The save's body is pointed at the other shop on its way to the server (a forged shop id).
  await page.route("**/dashboard/loyalty", async (route) => {
    const req = route.request();
    const body = req.postData();
    if (
      req.method() !== "POST" ||
      !req.headers()["next-action"] ||
      !body?.includes('"bonusGold"')
    ) {
      await route.continue();
      return;
    }
    const args = JSON.parse(body) as [{ shopId: string }];
    args[0].shopId = other;
    await route.continue({ postData: JSON.stringify(args) });
  });
  await page.goto("/dashboard/loyalty");
  const card = page.getByTestId("game-reward-settings");
  await card.getByRole("switch", { name: "Game rewards" }).click();
  await card.getByTestId("game-reward-save").click();
  await expect(card.getByRole("alert")).toHaveText("You don't have access to this.");
  expect(await auditCount(page.request, owner.userId)).toBe(0);
  await page.unroute("**/dashboard/loyalty");
  await page.reload();
  await expect(card.getByRole("switch", { name: "Game rewards" })).not.toBeChecked();
});
