import { expect, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/** P3-01 (journey 5) on the production build: rate a visit, post on Google, send to the shop privately. */
const SERVER_MS = 15_000;
const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

async function seedShop(page: Page, memberUserId: string) {
  const name = `Brew & Bloom ${Math.random().toString(36).slice(2, 8)}`;
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name, details: true, programme: "sample", memberUserId, visits: 1 },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return { name, ...((await res.json()) as { shopId: string; shopCode: string }) };
}

/** Clipboard writes are recorded, or refused as iOS does; Google answers without the network. */
async function stubGoogle(page: Page, clipboard: "allowed" | "denied"): Promise<void> {
  await page
    .context()
    .route("https://search.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }),
    );
  await page.addInitScript((allowed) => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          if (!allowed) return Promise.reject(new DOMException("denied", "NotAllowedError"));
          document.documentElement.dataset.copied = text;
          return Promise.resolve();
        },
      },
    });
  }, clipboard === "allowed");
}

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );

/** DEBUG ONLY (scratch branch): what the sheet and the button do for up to 25 s after the resize. */
async function probe(page: Page, google: Locator, label: string): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __raf?: number };
    if (w.__raf !== undefined) return;
    w.__raf = 0;
    const tick = () => {
      w.__raf = (w.__raf ?? 0) + 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const t0 = Date.now();
  let last = "";
  for (let i = 0; i < 50; i++) {
    const s = await google.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const panel = el.closest<HTMLElement>("[data-part=panel]");
      const p = panel?.getBoundingClientRect();
      const box = (b?: DOMRect) =>
        b ? [b.left, b.top, b.right, b.bottom].map((n) => Math.round(n)).join(",") : "-";
      return {
        ok: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        text: [
          `inner ${String(innerWidth)}x${String(innerHeight)}`,
          `vv ${String(Math.round(visualViewport?.width ?? 0))}x${String(Math.round(visualViewport?.height ?? 0))}`,
          `lg ${String(matchMedia("(min-width: 1024px)").matches)}`,
          `kind ${panel?.closest("dialog")?.dataset.kind ?? "?"}`,
          `dialogs ${String(document.querySelectorAll("dialog[open]").length)}`,
          `btn ${box(r)}`,
          `panel ${box(p)}`,
          `scroll ${String(scrollX)},${String(scrollY)}`,
          `tf ${panel ? getComputedStyle(panel).transform : "-"}`,
          `anim ${
            panel
              ? panel
                  .getAnimations({ subtree: true })
                  .map(
                    (a) =>
                      `${a.playState}${a.pending ? "(pending)" : ""}@${String(Math.round(Number(a.currentTime ?? 0)))}`,
                  )
                  .join("|")
              : "-"
          }`,
        ].join(" · "),
        raf: (window as unknown as { __raf?: number }).__raf ?? -1,
      };
    });
    const io = await google.evaluate((el) =>
      Promise.race([
        new Promise<string>((done) => {
          new IntersectionObserver((e, o) => {
            o.disconnect();
            done(String(e[0]?.intersectionRatio));
          }).observe(el);
        }),
        new Promise<string>((done) =>
          setTimeout(() => {
            done("no callback in 400ms");
          }, 400),
        ),
      ]),
    );
    const line = `${s.text} · io ${io}`;
    if (line !== last)
      console.warn(`PROBE ${label} +${String(Date.now() - t0)}ms raf ${String(s.raf)} · ${line}`);
    last = line;
    if (s.ok && io === "1" && i > 0) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  console.warn(`PROBE ${label} NEVER SETTLED after ${String(Date.now() - t0)}ms`);
}

for (const stars of [1, 5]) {
  test(`[P3-01] [J5] ${String(stars)} star: post on Google and send to the shop, both`, async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    await stubGoogle(page, "allowed");
    const { userId } = await signInAs("customer", { profile: true });
    const shop = await seedShop(page, userId);
    await page.goto(`/s/${shop.shopCode}`);
    await page.getByTestId("landing-rate").click();
    const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    await sheet.getByRole("radio", { name: stars === 1 ? "1 star" : "5 stars" }).click();
    await sheet.getByRole("button", { name: "Quick service" }).click();
    await sheet.getByLabel("Add a note (optional)").fill("In and out in five minutes.");
    const google = sheet.getByRole("button", { name: "Post on Google" });
    const toShop = sheet.getByRole("button", { name: "Send to the shop privately" });
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() =>
          sheet.evaluate((el) =>
            el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
          ),
        )
        .toBe(true);
      await probe(page, google, `${String(stars)}-star ${String(width)}x${String(height)}`);
      await expect(google).toBeInViewport({ ratio: 1, timeout: 15_000 });
      await expect(toShop).toBeInViewport({ ratio: 1 });
      // Layout size: the pop-in's scale doesn't change it.
      const size = (el: HTMLElement) => [el.offsetWidth, el.offsetHeight];
      expect(await google.evaluate(size)).toEqual(await toShop.evaluate(size));
      await shoot(`review-${String(stars)}-star-${String(width)}`, { fullPage: false });
    }
    const popup = page.waitForEvent("popup");
    await google.click();
    await expect.poll(async () => (await popup).url()).toContain("writereview?placeid=ChIJ");
    await (await popup).close();
    await expect(page.locator("html")).toHaveAttribute(
      "data-copied",
      "In and out in five minutes.",
    );
    await toShop.click();
    await expect(sheet.getByRole("status")).toHaveText(`Sent to ${shop.name}. Thank you.`, {
      timeout: SERVER_MS,
    });
    await expect(toShop).toBeDisabled();
    await shoot(`review-sent-${String(stars)}-star`, { fullPage: false });
  });
}

test("[P3-01] [J5] from a receipt, clipboard refused: copy field and link; Esc closes", async ({
  page,
  signInAs,
  shoot,
}) => {
  await stubGoogle(page, "denied");
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  await page.goto(`/shops/${shop.shopId}`);
  await hydrated(page);
  await page.getByTestId("shop-receipt-open").first().click();
  await page.getByRole("button", { name: "Rate this visit" }).click();
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await sheet.getByRole("radio", { name: "3 stars" }).click();
  await sheet.getByLabel("Add a note (optional)").fill("Good tea.");
  await sheet.getByRole("button", { name: "Post on Google" }).click();
  await expect(sheet.getByLabel("Your review")).toHaveValue("Good tea.");
  await expect(sheet.getByRole("link", { name: "Open Google" })).toBeVisible();
  await shoot("review-copy-field", { fullPage: false });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});
