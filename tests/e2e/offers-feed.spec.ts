import path from "node:path";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P3-05 (part of journey 6) on the production build: the public offers feed, near me, bookmarks, the offer page, the
 * shop page's carousel (C-74) and the landing's "Today's offer". Who may see which offer, at which time, is the
 * integration suite's (tests/integration/offers-feed*.test.ts, injected clock).
 */

type SeedOffer = {
  title: string;
  kind?: "shop" | "daily_drop";
  endsInSec?: number;
  ageRestricted?: boolean;
  featured?: boolean;
};
type Seeded = { shopId: string; shopCode: string; name: string; ids: string[] };

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

async function seed(page: Page, offers: SeedOffer[], memberUserId?: string): Promise<Seeded> {
  const name = `Brew & Bloom ${unique()}`;
  const shop = await post<{ shopId: string; shopCode: string }>(page, "shop", {
    status: "active",
    name,
    details: true,
    programme: "sample",
    ...(memberUserId ? { memberUserId } : {}),
  });
  const { ids } = await post<{ ids: string[] }>(page, "offers", { shopId: shop.shopId, offers });
  return { ...shop, name, ids };
}

/** A photo in place of the flat stub banner, so the screenshots show a real card. */
test.beforeEach(async ({ page }) => {
  await page.route("**/dev-cdn/public/shops/**", (route) =>
    route.fulfill({
      path: path.join(__dirname, "fixtures", "shop-cover.jpg"),
      contentType: "image/jpeg",
    }),
  );
});

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

const card = (page: Page, title: string) =>
  page.getByTestId("offers-list").getByTestId("feed-offer").filter({ hasText: title });

test("[P3-05] [J6] a visitor browses, searches and opens an offer, then is asked to sign in", async ({
  page,
  shoot,
}) => {
  test.setTimeout(90_000);
  const tag = unique();
  const { ids, name } = await seed(page, [
    { title: `2-for-1 brunch ${tag}`, featured: true },
    { title: `Free cookie ${tag}` },
    { title: `Wine night ${tag}`, ageRestricted: true },
    { title: `Half-price cake ${tag}`, kind: "daily_drop" },
  ]);
  // Cards aren't prefetched: they would use up the per-IP limit a shop's customers share.
  const prefetched: string[] = [];
  const note = (r: { url: () => string }): void => {
    if (/\/offers\/[0-9a-f-]{36}/.test(r.url())) prefetched.push(r.url());
  };
  page.on("request", note);
  await page.goto("/offers");
  await hydrated(page);
  await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
  const drop = page.getByTestId("offers-drops").getByTestId("feed-offer").filter({ hasText: tag });
  await expect(drop.getByTestId("offer-ends")).toHaveText(/^Ends in /);
  const featured = page.getByTestId("offers-featured").getByTestId("feed-offer");
  expect(await featured.count()).toBeGreaterThan(0);
  expect(await featured.count()).toBeLessThanOrEqual(3);
  for (const f of await featured.all()) await expect(f).toContainText("Featured · Ad");
  for (const [w, h] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`feed-${String(w)}`);
  }

  expect(prefetched).toEqual([]);
  page.off("request", note);

  const search = page.getByRole("searchbox", { name: "Search shops or offers" });
  await search.fill(tag);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}`));
  await expect(card(page, `Free cookie ${tag}`)).toBeVisible();
  await expect(page.getByText(`Wine night ${tag}`)).toHaveCount(0);

  await card(page, `Free cookie ${tag}`)
    .getByRole("link", { name: `Free cookie ${tag}`, exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: `Free cookie ${tag}` })).toBeVisible();
  await expect(page.getByTestId("offer-shop")).toContainText(name);
  await expect(page.getByTestId("offer-page-validity")).toHaveText(
    /^Valid until \d{1,2} \w{3} \d{4}/,
  );
  await expect(page.getByTestId("offer-more")).toContainText(`2-for-1 brunch ${tag}`);
  for (const [w, h] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`offer-${String(w)}`);
  }
  await expect(page.getByTestId("offer-claim")).toHaveAttribute(
    "href",
    `/sign-in?returnTo=${encodeURIComponent(`/offers/${ids[1] ?? ""}`)}`,
  );

  // The heart keeps its size beside a 60-character title (P3-B close H2).
  const long = `${"Long title ".repeat(5)}${tag}`.padEnd(60, "x").slice(0, 60);
  const wide = await seed(page, [{ title: long }]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/offers/${wide.ids[0] ?? ""}`);
  const heart = page.getByTestId("offer-save").first();
  await expect(heart).toBeVisible();
  const box = await heart.boundingBox();
  expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
  await shoot("offer-long-320");

  // An 18+ offer, and an id that never existed: the same page for a visitor.
  for (const id of [ids[2] ?? "", "0199d3e0-0000-7000-8000-00000000dead"]) {
    await page.goto(`/offers/${id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "This offer is no longer available" }),
    ).toBeVisible();
    await expect(page.getByTestId("offer-claim")).toHaveCount(0);
  }
});

test("[P3-05] near me: a refused location offers the postcode field; the position stays out of URLs", async ({
  page,
  context,
}) => {
  const tag = unique();
  await seed(page, [{ title: `Near treat ${tag}` }]);
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  await context.clearPermissions();
  await page.addInitScript(() => {
    // Refused once, then allowed: the same for every engine.
    let asked = 0;
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      configurable: true,
      value: (ok: PositionCallback, no: PositionErrorCallback) => {
        asked += 1;
        if (asked === 1) no({ code: 1, message: "denied" } as GeolocationPositionError);
        else
          ok({
            coords: { latitude: 51.5251, longitude: -0.0761 },
            timestamp: Date.now(),
          } as GeolocationPosition);
      },
    });
  });
  await page.goto(`/offers?q=${tag}`);
  await hydrated(page);
  await page.getByRole("radio", { name: /Near me/ }).click();
  await expect(page.getByTestId("near-postcode")).toBeVisible();
  await page.getByRole("button", { name: "Find offers" }).click();
  await expect(page.getByText("Enter a full UK postcode, like NW1 7JL.")).toBeVisible();

  await page.getByRole("radio", { name: "All offers" }).click();
  await page.getByRole("radio", { name: /Near me/ }).click();
  await expect(card(page, `Near treat ${tag}`)).toContainText(/\d+ m/);
  expect(urls.filter((u) => /51\.52|-?0\.076/.test(u))).toEqual([]);
});

test("[P3-05] near me by postcode: unknown, service down and nothing nearby each say so; the feed stays", async ({
  page,
}) => {
  const tag = unique();
  await seed(page, [{ title: `Far treat ${tag}` }]);
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      configurable: true,
      value: (_: PositionCallback, no: PositionErrorCallback) => {
        no({ code: 1, message: "denied" } as GeolocationPositionError);
      },
    });
  });
  await page.goto(`/offers?q=${tag}`);
  await hydrated(page);
  await page.getByRole("radio", { name: /Near me/ }).click();
  const postcode = page.getByRole("textbox", { name: "Postcode" });
  // The test provider's answers: no such postcode, then the service being down, then Manchester (the shop is in London).
  for (const [value, message] of [
    ["B1 1AA", "We couldn't find that postcode. Check it and try again."],
    ["ZZ1 1ZZ", "We can't look up postcodes right now. Please try again in a moment."],
  ] as const) {
    await postcode.fill(value);
    await page.getByRole("button", { name: "Find offers" }).click();
    await expect(page.getByText(message)).toBeVisible();
  }
  await postcode.fill("M1 1AE");
  await page.getByRole("button", { name: "Find offers" }).click();
  await expect(page.getByText("No offers within 5 km")).toBeVisible();
  await page.getByRole("button", { name: "See all offers" }).click();
  await expect(card(page, `Far treat ${tag}`)).toBeVisible();
  // The whole postcode, not "ZZ1" alone: the random tag in `?q=` can start with it (zz1l9i, fix-qa-1212-5 gate).
  expect(
    urls.filter((u) => /M1(%20|\+)?1AE|ZZ1(%20|\+)?1ZZ|B1(%20|\+)?1AA|53\.479/i.test(u)),
  ).toEqual([]);
});

test("[P3-05] HTML: fresh nonce per request, never cacheable by a shared cache", async ({
  request,
}) => {
  const nonces: (string | undefined)[] = [];
  for (let i = 0; i < 2; i++) {
    const res = await request.get("/offers");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(
      res.headers()["content-security-policy"] ?? "",
    )?.[1];
    expect(nonce).toBeDefined();
    expect(await res.text()).toContain(`nonce="${nonce ?? "missing"}"`);
    nonces.push(nonce);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
});

test("[P3-05] a customer saves an offer and it stays saved; an offer ending while open loses its claim", async ({
  page,
  signInAs,
}) => {
  await signInAs("customer");
  const tag = unique();
  const { ids } = await seed(page, [{ title: `Keep me ${tag}` }]);
  await page.goto(`/offers?q=${tag}`);
  await hydrated(page);
  const save = card(page, `Keep me ${tag}`).getByTestId("offer-save");
  await expect(save).toHaveAttribute("aria-pressed", "false");
  await save.click();
  await expect(
    page.getByRole("region", { name: "Notifications" }).getByText("Offer saved"),
  ).toBeVisible();
  await page.reload();
  await expect(save).toHaveAttribute("aria-pressed", "true");

  const soon = await seed(page, [{ title: `Nearly over ${tag}`, endsInSec: 12 }]);
  const feed = await page.context().newPage();
  await Promise.all([
    page.goto(`/offers/${soon.ids[0] ?? ""}`),
    feed.goto(`/offers?q=${encodeURIComponent(`Nearly over ${tag}`)}`),
  ]);
  await expect(page.getByTestId("offer-ended")).toBeVisible({ timeout: 20_000 });
  await expect(card(feed, `Nearly over ${tag}`).getByTestId("offer-ends")).toHaveText("Ended");
  await feed.close();
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "This offer is no longer available" }),
  ).toBeVisible();
  expect(ids).toHaveLength(1);
});

test("[P3-05] C-74: the shop page shows its offers, and the landing today's offer", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(60_000);
  const me = await signInAs("customer");
  const tag = unique();
  const shop = await seed(
    page,
    [{ title: `Free cookie ${tag}` }, { title: `Cake drop ${tag}`, kind: "daily_drop" }],
    me.userId,
  );
  for (const [w, h] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/shops/${shop.shopId}`);
    await expect(page.getByTestId("shop-offers")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("shop-offers").getByTestId("feed-offer")).toHaveCount(2);
    // P3-14 (P3-B close review): from lg the offers head the right column, beside the vault; on a phone they
    // come before it.
    const offersBox = await page.getByTestId("shop-offers").boundingBox();
    const vaultBox = await page.getByTestId("shop-vault").boundingBox();
    if (!offersBox || !vaultBox) throw new Error("offers or vault not laid out");
    if (w >= 1024) {
      expect(offersBox.x).toBeGreaterThan(vaultBox.x + vaultBox.width);
      expect(Math.abs(offersBox.y - vaultBox.y)).toBeLessThan(2);
      // The strip stays inside its column (no phone bleed past the column's right edge).
      const strip = await page.getByTestId("shop-offers").getByRole("list").boundingBox();
      const settings = await page.getByTestId("shop-settings").boundingBox();
      if (!strip || !settings) throw new Error("strip or settings not laid out");
      expect(strip.x + strip.width).toBeLessThanOrEqual(settings.x + settings.width + 1);
    } else {
      expect(offersBox.y + offersBox.height).toBeLessThanOrEqual(vaultBox.y);
    }
    await shoot(`shop-${String(w)}`);
  }
  await page.goto(`/s/${shop.shopCode}`);
  await expect(page.getByTestId("landing-offer")).toContainText(`Cake drop ${tag}`);
  for (const [w, h] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`landing-${String(w)}`);
  }

  const none = await post<{ shopId: string }>(page, "shop", {
    status: "active",
    memberUserId: me.userId,
  });
  await page.goto(`/shops/${none.shopId}`);
  await expect(page.getByTestId("shop-settings")).toBeVisible();
  await expect(page.getByTestId("shop-offers")).toHaveCount(0);
});

/**
 * fix-qa-1212 Customer 3 ("card images appear a fraction of a second late"): the shop page's offers strip (above
 * the vault on a phone) loaded every photo lazily, and the feed's strips and list only their first, so cards on
 * the first screen waited for layout before their photo was even asked for. Every offer photo on the first
 * screen loads at once, only the page's first takes high priority, and each photo's box holds its 16:9 size on
 * the dark photo ground until the file arrives.
 */
test("[P3-05] (fix-qa-1212) offer photos on the first screen load at once, on a sized dark ground until they arrive", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const tag = unique();
  const shop = await seed(
    page,
    [
      { title: `Flat white ${tag}` },
      { title: `Croissant ${tag}` },
      { title: `Sourdough ${tag}` },
      { title: `Brunch ${tag}` },
      { title: `Bun drop ${tag}`, kind: "daily_drop" },
    ],
    me.userId,
  );
  // Hold every banner: the boxes are judged before any photo has arrived.
  const held: Array<() => Promise<void>> = [];
  await page.route("**/dev-cdn/public/shops/**", (route) => {
    held.push(() => route.fallback());
  });
  for (const [w, h] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const where of [`/shops/${shop.shopId}`, "/offers"]) {
      await page.goto(where, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("feed-offer").first()).toBeVisible({ timeout: 15_000 });
      const photos = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".m-feed-card .m-offer-photo")].map((box) => {
          const r = box.getBoundingClientRect();
          const img = box.querySelector("img");
          return {
            where: `${box.closest("[data-testid^='offers-'],[data-testid='shop-offers']")?.getAttribute("data-testid") ?? "?"} ${String(Math.round(r.top))}`,
            inView: r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0,
            ratio: r.width / r.height,
            ground: getComputedStyle(box).backgroundColor,
            loading: img?.getAttribute("loading") ?? "none",
            high: img?.getAttribute("fetchpriority") === "high",
          };
        }),
      );
      const label = `${where.startsWith("/shops") ? "shop page" : "/offers"} at ${String(w)}`;
      const first = photos.filter((p) => p.inView);
      expect(first.length, `${label}: offer photos on the first screen`).toBeGreaterThan(0);
      for (const p of first) {
        expect(p.loading, `${label}: the first-screen photo in ${p.where} loads at once`).not.toBe(
          "lazy",
        );
        expect(p.ratio, `${label}: the box keeps its 16:9 size before the photo`).toBeCloseTo(
          16 / 9,
          1,
        );
        expect(p.ground, `${label}: the dark photo ground shows meanwhile`).toBe("rgb(42, 32, 20)");
      }
      expect(
        photos.filter((p) => p.high).length,
        `${label}: one high-priority photo at most`,
      ).toBeLessThanOrEqual(1);
      for (const release of held.splice(0)) await release();
    }
  }
});
