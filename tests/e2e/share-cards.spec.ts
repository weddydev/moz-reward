import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";

// P3-12 share cards and the monthly recap on the production build (PRODUCT §10–11, DESIGN §11, SECURITY §7): Me shows
// last month's recap; Share downloads the card where the browser can't share files (`canShare` false), hands the PNG
// to the share sheet where it can, and says nothing when the sheet is closed. The card route renders all three cards
// at both sizes (PNG header 1080×1350 / 1080×1920), answers a matching `If-None-Match` with a 304, and only for the
// signed-in customer they describe: another customer's reward → 404, a recap URL → that customer's own card or 404,
// signed out → 401. Screenshots: Me's recap 390/320/1440; the six cards are written next to them for inspection
// (.artifacts/screens/P3-12).

const SERVER_MS = 15_000;
const SIZES = { portrait: [1080, 1350], story: [1080, 1920] } as const;
type Size = keyof typeof SIZES;

const cardUrl = (kind: string, subject: string, size: Size = "portrait"): string =>
  `/api/me/share-cards/${kind}/${encodeURIComponent(subject)}?size=${size}`;

async function post<T>(request: APIRequestContext, action: string, data: unknown): Promise<T> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), `${action} ${String(res.status())}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** A shop on the sample programme (+100 gold a visit; milestones at 250/500/750 of 1,000) with the user a member. */
async function memberShop(
  request: APIRequestContext,
  userId: string,
  name: string,
  progressGold: number,
): Promise<string> {
  const { shopId } = await post<{ shopId: string }>(request, "shop", {
    status: "active",
    name,
    programme: "sample",
    memberUserId: userId,
    member: { purchaseCount: 3, progressGold },
  });
  return shopId;
}

/** The PNG's width and height from its IHDR chunk (bytes 16–23), after checking the signature. */
function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8).toString("hex"), "PNG signature").toBe("89504e470d0a1a0a");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

async function expectCard(res: APIResponse, size: Size): Promise<Buffer> {
  expect(res.status(), await res.text().catch(() => "")).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/png");
  expect(res.headers()["cache-control"]).toBe("private, no-cache");
  expect(res.headers().etag).toMatch(/^"[0-9a-f]{32}"$/);
  const body = await res.body();
  expect(pngSize(body)).toEqual(SIZES[size]);
  return body;
}

/**
 * Stands in for the browser's share sheet: `canShare` answers per `window.__shareMode` ("download": no, so the card
 * downloads; "share" / "cancel": yes), `share` records the file it was given and, for "cancel", rejects with the
 * `AbortError` a closed sheet gives.
 */
async function stubShareSheet(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __shareMode: string;
      __shared: { name: string; type: string; size: number; head: string }[];
    };
    w.__shareMode = "download";
    w.__shared = [];
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: (data?: ShareData) => w.__shareMode !== "download" && Array.isArray(data?.files),
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        const file = data.files?.[0];
        if (file) {
          const head = Array.from(new Uint8Array(await file.slice(0, 8).arrayBuffer()))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
          w.__shared.push({ name: file.name, type: file.type, size: file.size, head });
        }
        if (w.__shareMode === "cancel") throw new DOMException("Share canceled", "AbortError");
      },
    });
  });
}

const shareMode = (page: Page, mode: "download" | "share" | "cancel") =>
  page.evaluate((m) => {
    (window as unknown as { __shareMode: string }).__shareMode = m;
  }, mode);

test("[P3-12] Me shows last month's recap; Share downloads the card when files can't be shared, shares the PNG when they can, and a closed sheet says nothing", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const { month } = await post<{ month: string }>(page.request, "monthly-recap", {
    userId: me.userId,
    visits: 6,
    gold: 1240,
    ingots: 1,
    favouriteShopName: "Brew & Bloom Café",
  });
  await stubShareSheet(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/me");

  const recap = page.getByTestId("me-recap");
  await expect(recap).toBeVisible();
  await expect(recap).toHaveAttribute("data-month", month);
  await expect(recap).toContainText("Your month in gold");
  // P3-D close design LOW: no "Nothing here yet" placeholder under a filled recap.
  await expect(page.getByTestId("placeholder-card")).toHaveCount(0);
  const label = new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "Europe/London",
  });
  await expect(recap.getByRole("heading", { level: 2 })).toHaveText(label);
  await expect(recap.locator("dd")).toHaveText(["6", "1,240", "1"]);
  await expect(recap.locator("dt")).toHaveText(["visits", "gold earned", "ingot filled"]);
  await expect(recap).toContainText("Favourite shop: Brew & Bloom Café");
  await shoot("me-recap-390");

  // canShare false → the card downloads (a PNG named for its kind and size) and the status line says so.
  const share = page.getByTestId("me-recap-share");
  const note = page.getByTestId("me-recap-share-note");
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  const download = page.waitForEvent("download", { timeout: SERVER_MS });
  await share.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("moz-rewards-recap-portrait.png");
  // saveAs, not path(): the gate's browsers run in the Linux container, where path() isn't available (KI-315).
  const saved = test.info().outputPath("recap-portrait.png");
  await file.saveAs(saved);
  expect(pngSize(readFileSync(saved))).toEqual(SIZES.portrait);
  await expect(note).toHaveText("Card saved to your downloads.");

  // canShare true → the share sheet gets the PNG file (no download, no message).
  await shareMode(page, "share");
  const story = page.getByTestId("me-recap-share-story");
  await story.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared), {
      timeout: SERVER_MS,
    })
    .toEqual([
      {
        name: "moz-rewards-recap-story.png",
        type: "image/png",
        size: expect.any(Number) as unknown as number,
        head: "89504e470d0a1a0a",
      },
    ]);
  await expect(page.getByTestId("me-recap-share-story-note")).toHaveText("");

  // The sheet closed by the customer (AbortError) → nothing: no error, no download, the earlier note cleared.
  await shareMode(page, "cancel");
  await share.click();
  await expect
    .poll(
      () => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared.length),
      { timeout: SERVER_MS },
    )
    .toBe(2);
  await expect(share).not.toHaveAttribute("aria-busy", "true");
  await expect(note).toHaveText("");
  expect(downloads).toBe(1);

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(recap).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await shoot("me-recap-320");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(recap).toBeVisible();
  await shoot("me-recap-1440");
});

test("[P3-12] the three cards render at both sizes for their customer only: another customer's reward → 404, a recap URL → their own card or 404, signed out → 401", async ({
  page,
  browser,
  baseURL,
  request,
  signInAs,
}, testInfo) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  // One approval fills an ingot at one shop (a main reward: the ingot card), another reaches the 75 % milestone
  // at the other (a milestone reward: the reward card).
  const ingotShop = await memberShop(page.request, me.userId, "Copper Kettle", 950);
  const milestoneShop = await memberShop(page.request, me.userId, "Brew & Bloom Café", 700);
  await post(page.request, "approve-visit", { shopId: ingotShop, userId: me.userId });
  await post(page.request, "approve-visit", { shopId: milestoneShop, userId: me.userId });
  const { rewards } = await post<{ rewards: { id: string; kind: string; shopId: string }[] }>(
    page.request,
    "user-rewards",
    { userId: me.userId },
  );
  const main = rewards.find((r) => r.kind === "main" && r.shopId === ingotShop);
  const milestone = rewards.find((r) => r.kind === "milestone" && r.shopId === milestoneShop);
  expect(main, JSON.stringify(rewards)).toBeTruthy();
  expect(milestone, JSON.stringify(rewards)).toBeTruthy();
  if (!main || !milestone) return;
  const { month } = await post<{ month: string }>(page.request, "monthly-recap", {
    userId: me.userId,
    visits: 9,
    gold: 2150,
    ingots: 2,
    favouriteShopName: "Copper Kettle",
  });

  const subjects = [
    ["reward", milestone.id],
    ["ingot", main.id],
    ["recap", month],
  ] as const;
  const dir = path.join(".artifacts", "screens", "P3-12");
  mkdirSync(dir, { recursive: true });
  const etags = new Map<string, string>();
  for (const [kind, subject] of subjects) {
    for (const size of Object.keys(SIZES) as Size[]) {
      const res = await page.request.get(cardUrl(kind, subject, size));
      const body = await expectCard(res, size);
      etags.set(`${kind}-${size}`, res.headers().etag ?? "");
      writeFileSync(
        path.join(dir, `card-${kind}-${size}--${testInfo.project.name}.png`),
        new Uint8Array(body),
      );
    }
  }
  // Six different cards; the same card asked again with its ETag → 304, nothing re-rendered or sent.
  expect(new Set(etags.values()).size).toBe(6);
  const again = await page.request.get(cardUrl("recap", month), {
    headers: { "If-None-Match": etags.get("recap-portrait") ?? "" },
  });
  expect(again.status()).toBe(304);
  expect(again.headers().etag).toBe(etags.get("recap-portrait"));
  expect((await again.body()).length).toBe(0);
  // An ingot card needs the ingot's main reward; a bad size or kind is the same 404.
  expect((await page.request.get(cardUrl("ingot", milestone.id))).status()).toBe(404);
  expect((await page.request.get(`/api/me/share-cards/recap/${month}?size=square`)).status()).toBe(
    404,
  );
  expect((await page.request.get(cardUrl("badge", month))).status()).toBe(404);

  // Another customer, on their own device.
  const other = await newClientContext(browser, baseURL ?? "");
  try {
    const res = await other.request.post("/api/test/session", {
      data: { role: "customer" },
      headers: testApiHeaders(),
    });
    expect(res.status()).toBe(200);
    const { userId: otherId } = (await res.json()) as { userId: string };
    for (const size of Object.keys(SIZES) as Size[]) {
      const reward = await other.request.get(cardUrl("reward", milestone.id, size));
      expect(reward.status()).toBe(404);
      expect(reward.headers()["content-type"]).toContain("application/json");
      expect((await other.request.get(cardUrl("ingot", main.id, size))).status()).toBe(404);
      // No recap of their own for that month: 404, never the first customer's card.
      expect((await other.request.get(cardUrl("recap", month, size))).status()).toBe(404);
    }
    // With a recap of their own, the same URL is their own card (a different ETag).
    await post(other.request, "monthly-recap", {
      userId: otherId,
      month,
      visits: 1,
      gold: 40,
      ingots: 0,
      favouriteShopName: "Patel's Corner Store",
    });
    const own = await other.request.get(cardUrl("recap", month));
    await expectCard(own, "portrait");
    expect(own.headers().etag).not.toBe(etags.get("recap-portrait"));
    // The first customer's ETag doesn't earn the other a 304 for a card that isn't theirs.
    const borrowed = await other.request.get(cardUrl("recap", month), {
      headers: { "If-None-Match": etags.get("recap-portrait") ?? "" },
    });
    expect(borrowed.status()).toBe(200);
  } finally {
    await other.close();
  }

  // Signed out: 401 before anything is read, for a real subject and a made-up one alike.
  expect((await request.get(cardUrl("recap", month))).status()).toBe(401);
  expect((await request.get(cardUrl("reward", milestone.id))).status()).toBe(401);
  expect((await request.get(cardUrl("ingot", "not-a-reward"))).status()).toBe(401);
});
