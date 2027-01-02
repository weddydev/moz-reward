import path from "node:path";
import { expect, test } from "./support/test";
import { processUploads } from "./support/uploads";
import type { Locator, Page, Request } from "@playwright/test";

/**
 * P2-05 (production build): the owner's Settings page. Each card saves on its own and the values survive a reload;
 * the postcode lookup (fixture provider) places the pin, and with postcodes.io down the saved pin stays movable;
 * the VAT number is checked inline with nothing saved. Photos go through the hardened pipeline from the browser:
 * crop → presigned PUT to storage → submit → the image job (`/api/test/process-uploads`: the real job, run
 * in-process since E2E has no worker) → the CDN copy shows. OSM tiles are routed to a local PNG, so the map never
 * reaches the network. Staff get the 403 page. Screenshots at 320, 390 and 1440 (.artifacts/screens/P2-05).
 */

const PHOTO = path.join(__dirname, "fixtures", "shop-cover.jpg");
/** A 1×1 grey PNG stands in for every OSM tile. */
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);
const DAY = 24 * 60 * 60 * 1000;

/** The toast stack; the Settings "Notifications" card is a region too, but named by its heading, not a label. */
const toasts = (page: Page) => page.locator('[aria-label="Notifications"]');

async function routeTiles(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route("https://tile.openstreetmap.org/**", async (route) => {
    asked.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "image/png", body: TILE });
  });
  return asked;
}

/** Owner screens at 320, 390 and 1440 (CLAUDE.md §4 "Screenshots"). */
async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  opts?: { fullPage?: boolean },
): Promise<void> {
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await shoot(`${name}-${String(width)}`, opts);
  }
  if (before) await page.setViewportSize(before);
}

/** An image load is an end state: Linux WebKit draws ~1 frame a second (KI-10), so the 15 s limit, never the 5 s default. */
const LOAD_MS = 15_000;

/**
 * The image a slot shows has loaded from the CDN origin (a broken image has no natural width).
 * Thumbnails are `loading="lazy"`: below the fold (the gallery on iphone14) WebKit doesn't fetch one until it is
 * scrolled near, as for a real visitor, so the test scrolls to it first (KI-334).
 */
async function expectLoaded(page: Page, testId: string): Promise<void> {
  const img = page.getByTestId(testId).locator("img").first();
  await expect(img).toBeVisible();
  await img.scrollIntoViewIfNeeded();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
      timeout: LOAD_MS,
    })
    .toBe(true);
}

/** The room a field has beside its typed text, in px: below 0 the text is cut. */
const spareRoom = (field: Locator): Promise<number> =>
  field.evaluate((el: HTMLInputElement) => {
    const css = getComputedStyle(el);
    const pen = document.createElement("canvas").getContext("2d");
    if (!pen) throw new Error("no canvas");
    pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    const room = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    return room - pen.measureText(el.value).width;
  });

test.describe("[P2-05] shop settings", () => {
  test("owner: every card saves on its own and survives a reload; postcode pin; VAT checked inline", async ({
    page,
    signInAs,
    shoot,
    browserName,
    isMobile,
  }) => {
    // Nine saves, a reload and six full-page shots (three at 1440 × DPR 3 on iphone14, 10–12 s each on a loaded
    // CI shard): ~95 s on Linux WebKit before `shoot`'s resize waits (which add their own time), past `slow()`'s
    // 90 s (CI 47515456720, every attempt; KI-10). An end-state limit, not a timing check.
    if (browserName === "webkit" || isMobile) test.setTimeout(150_000);
    const tiles = await routeTiles(page);
    // RSC fetches (refreshes, prefetches) still open, until their body has arrived or they failed; and how many
    // have started, so a wait can tell a refresh that hasn't been sent yet from one that has finished.
    const rscOpen = new Set<Request>();
    let rscStarted = 0;
    page.on("request", (r) => {
      if (!r.url().includes("_rsc=")) return;
      rscOpen.add(r);
      rscStarted += 1;
    });
    page.on("requestfinished", (r) => rscOpen.delete(r));
    page.on("requestfailed", (r) => rscOpen.delete(r));
    await signInAs("owner");
    await page.goto("/dashboard/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    for (const title of [
      "Profile",
      "Photos",
      "Location",
      "Opening hours",
      "Special closures",
      "Quick picks",
      "Business details",
      "Notifications",
      "This device",
      "Plan",
    ]) {
      await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
    }
    await shootWidths(page, shoot, "settings-empty");

    // Profile.
    await page.getByLabel("Trading name").fill("Brew and Bloom");
    await page.getByLabel("Description").fill("Small-batch coffee and fresh flowers.");
    await page.getByTestId("settings-profile-save").click();
    await expect(toasts(page).getByText("Profile saved.")).toBeVisible();

    // Location: the postcode places the pin on the (routed) map, with OSM's attribution.
    await page.getByLabel("Address line 1").fill("12 Camden High Street");
    await page.getByLabel("Town or city").fill("London");
    await page.getByTestId("settings-postcode").fill("nw17jr");
    await page.getByTestId("settings-postcode-find").click();
    await expect(page.getByTestId("settings-postcode")).toHaveValue("NW1 7JR");
    await expect(page.getByTestId("settings-pin-map")).toBeVisible();
    await expect(page.getByTestId("pin-map-attribution")).toHaveText(
      "© OpenStreetMap contributors",
    );
    expect(tiles.length, "tiles asked for").toBeGreaterThan(0);
    await page.getByTestId("settings-location-save").click();
    await expect(toasts(page).getByText("Location saved.")).toBeVisible();
    // postcodes.io down: the saved pin is still there to move.
    await page.getByTestId("settings-postcode").fill("ZZ1 1ZZ");
    await page.getByTestId("settings-postcode-find").click();
    await expect(page.getByTestId("settings-postcode-note")).toHaveText(
      "We can't look up postcodes right now. You can still move the pin on the map.",
    );
    await expect(page.getByTestId("settings-pin-map")).toBeVisible();
    await page.getByTestId("settings-postcode").fill("NW1 7JR");

    // Hours: Monday 09:00 to 01:00 (past midnight), copied to Tue–Fri; the weekend stays closed.
    await page.getByRole("button", { name: "Add an opening time on Monday" }).click();
    await page.getByLabel("Monday opens").fill("09:00");
    await page.getByLabel("Monday closes").fill("01:00");
    await expect(
      page.getByTestId("settings-hours-day-1").getByText("Next day", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Copy Monday to Tue–Fri" }).click();
    await expect(page.getByLabel("Friday closes")).toHaveValue("01:00");
    await page.getByTestId("settings-hours-save").click();
    await expect(toasts(page).getByText("Opening hours saved.")).toBeVisible();

    // A closure a month ahead.
    const closure = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
    await page.getByTestId("settings-closure-date").fill(closure);
    await page.getByTestId("settings-closure-note").fill("Staff training");
    await page.getByTestId("settings-closure-add").click();
    await expect(page.getByTestId("settings-closure-list")).toContainText("Staff training");
    await page.getByTestId("settings-closures-save").click();
    await expect(toasts(page).getByText("Closures saved.")).toBeVisible();

    // Quick picks.
    await page.getByTestId("settings-quick-pick-add").click();
    await page.getByLabel("Item 1", { exact: true }).fill("Flat white");
    await page.getByLabel("Price (£)").fill("3.20");
    await page.getByTestId("settings-quick-picks-save").click();
    await expect(toasts(page).getByText("Quick picks saved.")).toBeVisible();

    // Business details: a bad VAT number is refused inline and nothing saves; a valid one saves.
    const vat = page.getByLabel("VAT number");
    await vat.fill("GB123456788");
    await page.getByTestId("settings-business-save").click();
    await expect(
      page.getByText("That isn't a valid UK VAT number. It looks like GB123456789."),
    ).toBeVisible();
    await expect(toasts(page).getByText("Business details saved.")).toHaveCount(0);
    await vat.fill("GB 980 7806 84");
    await page.getByTestId("settings-business-save").click();
    await expect(toasts(page).getByText("Business details saved.")).toBeVisible();

    // Notifications: the weekly email off.
    await page.getByRole("switch", { name: "Weekly email" }).click();
    const startedBefore = rscStarted;
    await page.getByTestId("settings-notifications-save").click();
    await expect(toasts(page).getByText("Notifications saved.")).toBeVisible();
    // Each save refreshes the page after its toast; a reload that cuts a refresh short (even mid-body) makes
    // WebKit log "Failed to fetch RSC payload" + "Load failed" (KI-52), so the reload waits until none is open.
    // The router queues the refresh behind the server action, so it may not have been sent when the toast shows:
    // wait for this save's refresh to start, then for every RSC fetch to finish.
    await expect
      .poll(() => rscStarted > startedBefore && rscOpen.size === 0, { timeout: 15_000 })
      .toBe(true);

    // Everything is still there after a reload.
    await page.reload();
    await expect(page.getByLabel("Trading name")).toHaveValue("Brew and Bloom");
    await expect(page.getByTestId("settings-postcode")).toHaveValue("NW1 7JR");
    await expect(page.getByTestId("settings-pin-map")).toBeVisible();
    await expect(page.getByLabel("Thursday closes")).toHaveValue("01:00");
    await expect(
      page.getByTestId("settings-hours-day-6").getByTestId("settings-hours-summary"),
    ).toHaveText("Closed");
    await expect(page.getByTestId("settings-closure-list")).toContainText("Staff training");
    await expect(page.getByLabel("Item 1", { exact: true })).toHaveValue("Flat white");
    await expect(vat).toHaveValue("GB980780684");
    await expect(page.getByRole("switch", { name: "Weekly email" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await shootWidths(page, shoot, "settings-filled");
    // The switches' coins are 3D layers: shot in view as well (a full-page capture can drop them off-screen).
    await page.getByTestId("settings-notifications").scrollIntoViewIfNeeded();
    await shoot("settings-notifications-in-view", { fullPage: false });
  });

  test("[P5-14] the map draws when Settings is opened from the menu, not only directly", async ({
    page,
    signInAs,
  }) => {
    const tiles = await routeTiles(page);
    await signInAs("owner");
    await page.goto("/dashboard");
    await expect(page.getByTestId("shop-realtime")).toBeAttached();
    const phone = page.locator('[data-portal-nav="bottom"]').getByRole("button", { name: "More" });
    if (await phone.isVisible()) {
      await phone.click();
      await page
        .getByRole("dialog", { name: "More" })
        .getByRole("link", { name: "Settings" })
        .click();
    } else {
      await page
        .locator('[data-portal-nav="side"]')
        .getByRole("link", { name: "Settings" })
        .click();
    }
    await expect(page).toHaveURL(/\/dashboard\/settings$/);
    await page.getByTestId("settings-postcode").fill("nw17jr");
    await page.getByTestId("settings-postcode-find").click();
    await expect(page.getByTestId("settings-pin-map")).toBeVisible();
    await expect.poll(() => tiles.length, { message: "tiles asked for" }).toBeGreaterThan(0);
  });

  test("[P5-14] the postcode box shows a whole postcode at every desktop width", async ({
    page,
    signInAs,
    shoot,
    isMobile,
  }) => {
    // The S-01 walk: at 1280 px "E1 6AN" read "E1 6A" and its label "Post…" (the card's half column, minus Find).
    await signInAs("owner");
    await page.goto("/dashboard/settings");
    const box = page.getByTestId("settings-postcode");
    await box.fill("SW1A 1AA");
    for (const width of [640, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => spareRoom(box), { message: String(width) }).toBeGreaterThanOrEqual(4);
      // Pictures at the desktop profiles only (see the links' test below).
      if (width !== 640 && !isMobile)
        await shoot(`settings-postcode-${String(width)}`, { fullPage: false });
    }
  });

  test("[P5-14] the shop's name, trading name and phone show in full at every desktop width", async ({
    page,
    signInAs,
    shoot,
  }) => {
    // The S-01 walk: at 1024 px "Brew & Bloc" was cut (half of a half-width card, minus the tick's room).
    await signInAs("owner");
    await page.goto("/dashboard/settings");
    const card = page.getByTestId("settings-profile");
    const fields = {
      "Shop name": "Brew & Bloc",
      "Trading name": "Brew & Bloc",
      Phone: "+44 20 7946 0018",
    };
    for (const [label, text] of Object.entries(fields))
      await card.getByLabel(label, { exact: true }).fill(text);
    for (const width of [640, 1024, 1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      for (const label of Object.keys(fields))
        await expect
          .poll(() => spareRoom(card.getByLabel(label, { exact: true })), {
            message: `${label} at ${String(width)}`,
          })
          .toBeGreaterThanOrEqual(0);
      if (width === 1024) await shoot("settings-profile-1024", { fullPage: false });
    }
  });

  test("[P5-14] links, address, closure note, Place ID and VAT number show in full at every desktop width", async ({
    page,
    signInAs,
    shoot,
    isMobile,
  }) => {
    await signInAs("owner");
    await page.goto("/dashboard/settings");
    const social = page.getByTestId("settings-social");
    const business = page.getByTestId("settings-business");
    const location = page.getByTestId("settings-location");
    // The links are the card's own example texts, typed: the same font and room as the placeholder.
    const fields: [string, Locator, string][] = [
      ["Instagram", social.getByLabel("Instagram", { exact: true }), "@brewandbloom"],
      ["Facebook", social.getByLabel("Facebook", { exact: true }), "facebook.com/brewandbloom"],
      ["Website", social.getByLabel("Website", { exact: true }), "https://brewandbloom.co.uk"],
      ["Line 2", location.getByLabel("Address line 2"), "12 Market Arcade"],
      ["Town", location.getByLabel("Town or city"), "Stratford-upon-Avon"],
      ["Note", page.getByTestId("settings-closure-note"), "Staff training"],
      ["Place ID", business.getByLabel("Google Place ID"), "ChIJN1t_tDeuEmsRUsoyG83frY4"],
      ["VAT number", business.getByLabel("VAT number"), "GB123456789"],
    ];
    for (const [, field, text] of fields) await field.fill(text);
    for (const width of [1024, 1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      const cut = async (): Promise<string[]> => {
        const rooms = await Promise.all(fields.map(([, field]) => spareRoom(field)));
        return fields.flatMap(([name], i) => ((rooms[i] ?? -1) < 0 ? [name] : []));
      };
      await expect.poll(cut, { message: `cut at ${String(width)}` }).toEqual([]);
      // Pictures at the desktop profiles only: a phone's 3x at 1024 px is drawn too slowly in software to hold still.
      if (width !== 1024 || isMobile) continue;
      for (const [name, card] of Object.entries({ social, location, business })) {
        await card.scrollIntoViewIfNeeded();
        await shoot(`settings-${name}-1024`, { fullPage: false });
      }
    }
  });

  test("owner: logo and a gallery photo go through crop → presigned upload → image job → CDN", async ({
    page,
    signInAs,
    shoot,
    browserName,
    isMobile,
  }) => {
    test.slow(
      browserName === "webkit" || isMobile,
      "image decode + canvas crop; CPU-rendered WebKit",
    );
    const owner = await signInAs("owner");
    if (!owner.shopId) throw new Error("owner without a shop");
    const shopId = owner.shopId;
    await page.goto("/dashboard/settings");
    // No logo yet: the metal monogram coin, never a bare initial (DESIGN §6.4; P2-A close design review M1).
    await expect(page.getByTestId("settings-logo").getByTestId("shop-coin")).toBeVisible();

    // Logo: the chooser opens the cropper (a circle for the logo).
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("settings-logo-change").click();
    await (await chooser).setFiles(PHOTO);
    const dialog = page.getByRole("dialog", { name: "Crop your logo" });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("cropper-use")).toBeEnabled();
    await shootWidths(page, shoot, "settings-cropper-logo", { fullPage: false });
    // The frame moves with the keyboard (arrow keys pan, + zooms).
    await page.getByTestId("cropper-frame").focus();
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowLeft");
    await page.getByTestId("cropper-use").click();
    await expect(dialog).toBeHidden();
    // Uploaded to storage straight from the browser; the page waits for the image job.
    await expect(page.getByTestId("settings-logo").getByRole("status")).toHaveText("Processing…");
    await processUploads(page, shopId);
    await expect(toasts(page).getByText("Photo updated.")).toBeVisible({ timeout: LOAD_MS }); // KI-10
    await expectLoaded(page, "settings-logo");
    await expect(page.getByRole("button", { name: "Change logo" })).toBeVisible();

    // A gallery photo.
    const galleryChooser = page.waitForEvent("filechooser");
    await page.getByTestId("settings-gallery-add").click();
    await (await galleryChooser).setFiles(PHOTO);
    await expect(page.getByRole("dialog", { name: "Crop your photo" })).toBeVisible();
    await page.getByTestId("cropper-use").click();
    await expect(page.getByTestId("settings-gallery-count")).toHaveText("0 of 6 photos");
    await expect(page.getByText("Processing…")).toBeVisible();
    await processUploads(page, shopId);
    await expect(toasts(page).getByText("Photo added.")).toBeVisible({ timeout: LOAD_MS }); // KI-10
    await expect(page.getByTestId("settings-gallery-count")).toHaveText("1 of 6 photos");
    await expectLoaded(page, "settings-gallery-item");
    await shootWidths(page, shoot, "settings-photos");
  });

  test("staff get the 403 page and no Settings nav item", async ({ page, signInAs, shoot }) => {
    const owner = await signInAs("owner");
    await page.context().clearCookies();
    if (!owner.shopId) throw new Error("owner without a shop");
    await signInAs("staff", { shopId: owner.shopId });
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
    const res = await page.goto("/dashboard/settings");
    expect(res?.status()).toBe(403);
    await expect(
      page.getByRole("heading", { level: 1, name: "You don't have access to this page" }),
    ).toBeVisible();
    await shoot("settings-staff-403");
  });
});

// fix-qa-1212 Visitor 3: the owner's social links, shown as icons on the shop page. A link on the wrong network's
// host is refused inline and nothing saves; what was typed as a handle or number lands as the network's own link.
test("[P2-05] social links (fix-qa-1212): saved from Settings (a bad one refused inline), shown as icons on the shop page", async ({
  page,
  browserName,
  signInAs,
  shoot,
}) => {
  // Live resizes for the shots on Chromium only: after one, Linux WebKit held the page's rendering update past the
  // test's budget (CI 49021902936 iphone14, `resizeObserved` timed out 4 of 4 alone; KI-104, KI-318). WebKit shoots
  // the size it loaded at (iphone14 is the 390 phone, webkit the 1280 desktop).
  const chromium = browserName === "chromium";
  const owner = await signInAs("owner");
  if (!owner.shopCode) throw new Error("owner without a shop");
  await page.goto("/dashboard/settings");
  // The fields are controlled: a fill before React hydrates is wiped by hydration (CI 49018024573, WebKit: only
  // WhatsApp, typed later, was saved). Wait until React owns the page.
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );
  const card = page.getByTestId("settings-social");
  await card.getByLabel("Instagram").fill("@bean.leaf");
  await card.getByLabel("Facebook").fill("https://evil.example/bean");
  await page.getByTestId("settings-social-save").click();
  await expect(card.getByText("Enter your Facebook page link")).toBeVisible();
  await expect(toasts(page).getByText("Social links saved.")).toHaveCount(0);

  await card.getByLabel("Facebook").fill("");
  await card.getByLabel("WhatsApp").fill("07700 900123");
  await expect(card.getByLabel("Instagram")).toHaveValue("@bean.leaf");
  await page.getByTestId("settings-social-save").click();
  await expect(toasts(page).getByText("Social links saved.")).toBeVisible();
  if (chromium) await shootWidths(page, shoot, "settings-social", { fullPage: false });
  else await shoot("settings-social", { fullPage: false });

  await page.goto(`/s/${owner.shopCode}`);
  const icons = page.getByTestId("landing-social");
  await expect(icons.getByRole("link")).toHaveCount(2);
  await expect(icons.locator('[data-network="instagram"]')).toHaveAttribute(
    "href",
    "https://www.instagram.com/bean.leaf",
  );
  await expect(icons.locator('[data-network="whatsapp"]')).toHaveAttribute(
    "href",
    "https://wa.me/447700900123",
  );
  await expect(icons.locator('[data-network="whatsapp"]')).toHaveAttribute("target", "_blank");
  for (const width of chromium ? [320, 390, 1440] : [0]) {
    if (width) await page.setViewportSize({ width, height: 900 });
    await icons.scrollIntoViewIfNeeded();
    await shoot(`landing-social-${width ? String(width) : "loaded"}`, { fullPage: false });
  }
});
