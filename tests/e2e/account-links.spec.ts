import { linkTabKey } from "./support/keys";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-13 step G3 on the production build (plan docs/phases/P2-13-plan.md §4, §5, §8): the public pages behind the
 * emailed links. Each link carries `#<id>.<token>`; the page drops the fragment from the address bar, shows the
 * same neutral page whatever it names, and sends the token only when the button is pressed (a form POST). The
 * data download needs no session; Me shows a ready export with its Download button, and a refusal comes back to
 * Me. Which request a token confirms, cancels or downloads, and every refusal: tests/integration/account-recovery
 * and dsar-export. Screenshots (.artifacts/screens/P2-13) at 320, 390 and 1440.
 */

const ID = "0b6f3c1e-8f5a-4d2b-9c7e-1a2b3c4d5e6f";
const UNKNOWN_TOKEN = "A".repeat(43);
const ZIP_NAME = /^moz-rewards-my-data-\d{4}-\d{2}-\d{2}\.zip$/;

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
): Promise<void> {
  // A page under a loading.tsx streams in hidden, and React reveals it on the next animation frame; text
  // assertions before this pass on the hidden copy. Linux WebKit can go 6 s without a frame after a load
  // (KI-10), so the first visible wait gets 15 s (KI-322, CI 47523849208: Me's h1 "not found" in 5 s).
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

/** Opens a link page with a fragment and waits until the page has read it and dropped it from the address bar. */
async function openLink(page: Page, path: string, id: string, token: string): Promise<void> {
  // A fresh load, as from an email: a goto that changes only the fragment would stay on the same document.
  await page.goto("about:blank");
  await page.goto(`${path}#${id}.${token}`);
  await expect(page.getByTestId("link-form")).toHaveAttribute("data-ready", "");
  expect(new URL(page.url()).hash).toBe("");
  expect(page.url()).not.toContain(token);
}

/** A router refresh, as any code on the page may ask for, waited out until its answer is in. */
async function refreshRouter(page: Page): Promise<void> {
  const answer = page.waitForResponse((r) => r.request().headers()["rsc"] === "1");
  await page.evaluate(() => {
    (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh();
  });
  await (await answer).finished();
}

/**
 * Follows the skip link by keyboard, and waits until the page has dealt with the change of fragment: the event comes a
 * moment after the address changes, so without this a test can finish on the page as it was before.
 */
async function followSkipLink(page: Page): Promise<void> {
  await page.evaluate(() => {
    delete document.documentElement.dataset.followed;
    // Added after the page's own listener, so it runs after it; the wait leaves React time to draw. The event says where
    // the link led: just after a load, Next's router may still write its clean address over `#main` (slow WebKit).
    const followed = (e: HashChangeEvent): void => {
      setTimeout(() => {
        document.documentElement.dataset.followed = new URL(e.newURL).hash;
      }, 250);
    };
    window.addEventListener("hashchange", followed, { once: true });
  });
  await page.keyboard.press(linkTabKey(page));
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-followed", "#main");
}

async function readyExport(
  page: Page,
  email: string,
): Promise<{ requestId: string; token: string }> {
  const res = await page.request.post("/api/test/dsar-ready-export", {
    data: { email },
    headers: testApiHeaders(),
  });
  expect(res.status(), "ready export").toBe(200);
  return (await res.json()) as { requestId: string; token: string };
}

test.describe("[P2-13] emailed link pages", () => {
  // WebKit reports the form POST that turns into a download as a failed request (KI-124); the download still
  // completes (asserted below). Only those two requests, only here.
  test.use({
    guardAllow: [
      /^requestfailed: POST \S+\/api\/(me\/)?data-export (Frame load interrupted|Provisional navigation canceled\.)$/,
    ],
  });

  test("recovery cancel and confirm: no link says so; the fragment leaves the address bar; an unknown token is 'invalid'", async ({
    page,
    shoot,
  }) => {
    // Five pages shot at three widths (slow on WebKit).
    test.setTimeout(120_000);
    // Without a fragment (or after a reload dropped it) the page says the link doesn't work, and offers no button.
    await page.goto("/account/recovery/cancel");
    await expect(page.getByTestId("link-missing")).toBeVisible();
    await expect(page.getByTestId("link-submit")).toHaveCount(0);

    await openLink(page, "/account/recovery/cancel", ID, UNKNOWN_TOKEN);
    await expect(
      page.getByRole("heading", { level: 1, name: "Stop the email change" }),
    ).toBeVisible();
    await shootWidths(page, shoot, "recovery-cancel");
    await page.getByTestId("link-submit").click();
    await expect(page).toHaveURL(/\/account\/recovery\/cancel\?result=invalid$/);
    await expect(page.getByTestId("link-result")).toHaveAttribute("data-result", "invalid");
    await shootWidths(page, shoot, "recovery-cancel-invalid");

    // Confirm; a reload after the page read the link finds the token gone with the fragment.
    await openLink(page, "/account/recovery/confirm", ID, UNKNOWN_TOKEN);
    await expect(
      page.getByRole("heading", { level: 1, name: "Confirm your new email address" }),
    ).toBeVisible();
    await shootWidths(page, shoot, "recovery-confirm");
    await page.reload();
    await expect(page.getByTestId("link-missing")).toBeVisible();

    await openLink(page, "/account/recovery/confirm", ID, UNKNOWN_TOKEN);
    await page.getByTestId("link-submit").click();
    await expect(page).toHaveURL(/\/account\/recovery\/confirm\?result=invalid$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "This link doesn't work" }),
    ).toBeVisible();

    // A malformed fragment is never sent.
    await page.goto(`/account/recovery/confirm#${ID}.short`);
    await expect(page.getByTestId("link-missing")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");

    // The result cards (the routes' answers) as the person sees them.
    await page.goto("/account/recovery/confirm?result=confirmed");
    await expect(page.getByTestId("link-result")).toHaveAttribute("data-result", "confirmed");
    await shootWidths(page, shoot, "recovery-confirmed");
    await page.goto("/account/recovery/cancel?result=cancelled");
    await expect(page.getByTestId("link-result")).toHaveAttribute("data-result", "cancelled");
    await shootWidths(page, shoot, "recovery-cancelled");
    // An unknown word shows the neutral page.
    await page.goto("/account/recovery/cancel?result=approved");
    await expect(page.getByTestId("link-missing")).toBeVisible();
  });

  test("[P5-14] a router refresh doesn't bring the link's token back to the address bar; the form keeps it (KI-282)", async ({
    page,
  }) => {
    for (const path of [
      "/account/recovery/cancel",
      "/account/recovery/confirm",
      "/my-data/download",
    ]) {
      await openLink(page, path, ID, UNKNOWN_TOKEN);
      // Every address the page shows from here on, so a token that comes back for a moment is seen too.
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { __seen: string[] }).__seen = seen;
        const look = (): void => {
          seen.push(window.location.href);
          requestAnimationFrame(look);
        };
        look();
      });
      await refreshRouter(page);
      // The router writes its address when it draws the answer: a second round trip ends after the first is drawn.
      await refreshRouter(page);
      expect(new URL(page.url()).hash, path).toBe("");
      const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
      expect(seen.filter((href) => href.includes("#"))).toEqual([]);
      await expect(page.getByTestId("link-form")).toHaveAttribute("data-ready", "");
      await expect(page.locator('input[name="token"]')).toHaveValue(UNKNOWN_TOKEN);
    }
  });

  test("[P5-14] a link opened in the same tab is read without a load: a second one, one after a missing one, a broken one", async ({
    page,
  }) => {
    const second = { id: "1c7a4d2f-9a6b-4e3c-8d8f-2b3c4d5e6f70", token: "B".repeat(43) };
    const idOf = page.locator('input[name="recoveryId"], input[name="requestId"]');
    const tokenOf = page.locator('input[name="token"]');
    for (const path of [
      "/account/recovery/cancel",
      "/account/recovery/confirm",
      "/my-data/download",
    ]) {
      // A link over another one: only the fragment changes, so the page stays where it is.
      await openLink(page, path, ID, UNKNOWN_TOKEN);
      await expect(tokenOf).toHaveValue(UNKNOWN_TOKEN);
      await page.evaluate(() => {
        document.documentElement.dataset.sameDocument = "";
      });
      await page.goto(`${path}#${second.id}.${second.token}`);
      await expect(tokenOf, path).toHaveValue(second.token);
      await expect(idOf).toHaveValue(second.id);
      await expect.poll(() => new URL(page.url()).hash).toBe("");
      // The router doesn't bring this one's token back either (KI-282).
      await refreshRouter(page);
      await refreshRouter(page);
      expect(page.url(), path).not.toContain("#");
      await expect(tokenOf).toHaveValue(second.token);

      // One that can't be used: neither it nor the link before it can be sent.
      await page.goto(`${path}#${ID}.short`);
      await expect(page.getByTestId("link-missing")).toBeVisible();
      await expect(page.getByTestId("link-submit")).toHaveCount(0);
      // The button that had the focus is gone: the message takes it, so it is also read out.
      await expect(page.getByTestId("link-unusable")).toBeFocused();
      await expect.poll(() => new URL(page.url()).hash).toBe("");

      // A link after "this link doesn't work": the button is there.
      await page.goto(`${path}#${ID}.${UNKNOWN_TOKEN}`);
      await expect(page.getByTestId("link-form")).toHaveAttribute("data-ready", "");
      await expect(tokenOf).toHaveValue(UNKNOWN_TOKEN);
      await expect.poll(() => new URL(page.url()).hash).toBe("");
      await expect(page.locator("html")).toHaveAttribute("data-same-document", "");
    }
  });

  test("[P5-14] the skip link keeps the link's token: the button is next, and still sends it", async ({
    page,
  }) => {
    for (const [path, answer] of [
      ["/account/recovery/cancel", /\/account\/recovery\/cancel\?result=invalid$/],
      ["/account/recovery/confirm", /\/account\/recovery\/confirm\?result=invalid$/],
      ["/my-data/download", /\/my-data\/download\?data=expired$/],
    ] as const) {
      await openLink(page, path, ID, UNKNOWN_TOKEN);
      await followSkipLink(page);
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("link-submit"), path).toBeFocused();
      await expect(page.locator('input[name="token"]')).toHaveValue(UNKNOWN_TOKEN);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(answer);
    }
  });

  for (const { path, ready, send, answer } of [
    {
      path: `/my-data/download#${ID}.${UNKNOWN_TOKEN}`,
      ready: '[data-testid="link-form"][data-ready]',
      send: async (page: Page) => {
        await page.getByTestId("link-submit").click();
      },
      answer: '[data-testid="link-result"][data-result="expired"]',
    },
    {
      path: `/staff/reset-password#${UNKNOWN_TOKEN}`,
      ready: 'button[type="submit"]:enabled',
      send: async (page: Page) => {
        await page.getByLabel("New password").fill("quiet-harbour-lantern-58");
        await page.getByLabel("Type it again").fill("quiet-harbour-lantern-58");
        await page.getByRole("button", { name: "Save new password" }).click();
      },
      answer: '[data-testid="password-link-dead"]',
    },
  ])
    test(`[P5-14] the skip link used before ${path.split("#")[0]} is ready goes to the content and leaves the link alone`, async ({
      page,
    }) => {
      // Every script file held back (slow-network.spec.ts): the page is there, React isn't.
      let release!: () => void;
      const released = new Promise<void>((r) => {
        release = r;
      });
      await page.route(/\/_next\/static\/chunks\/.*\.js(\?.*)?$/, async (route) => {
        await released;
        await route.continue();
      });
      const skip = page.getByRole("link", { name: "Skip to content" });
      const main = page.locator("#main");
      const entries = (): Promise<number> => page.evaluate(() => window.history.length);
      await page.goto(path, { waitUntil: "commit" });
      await expect(main.locator("button[type=submit]")).toBeVisible();
      const before = await entries();

      // A press for a new tab is the browser's (stopped here, so that none opens).
      await page.evaluate(() => {
        const look = (e: Event): void => {
          document.documentElement.dataset.left = String(!e.defaultPrevented);
          e.preventDefault();
        };
        window.addEventListener("click", look, { once: true });
      });
      await skip.focus();
      await skip.click({ modifiers: ["ControlOrMeta"] });
      await expect(page.locator("html")).toHaveAttribute("data-left", "true");
      await expect(main).not.toBeFocused();

      const pressEarly = async (): Promise<void> => {
        await skip.focus();
        await page.keyboard.press("Enter");
        await expect(main).toBeFocused();
        // No ring: it isn't a control.
        await expect(main).toHaveCSS("outline-style", "none");
        await expect(main).toHaveCSS("box-shadow", "none");
        expect(page.url()).toContain(path);
        expect(await entries()).toBe(before);
        await expect(page.locator(ready)).toHaveCount(0);
      };
      await pressEarly();
      // The link is still in the address, so a reload still works.
      await page.reload({ waitUntil: "commit" });
      await expect(main.locator("button[type=submit]")).toBeVisible();
      await pressEarly();

      release();
      await expect(page.locator(ready)).toBeVisible();
      await expect(main).toBeFocused();
      // The router's own copy of the address has no token either (KI-282), and this is its only history entry.
      await refreshRouter(page);
      await refreshRouter(page);
      expect(page.url()).not.toContain(UNKNOWN_TOKEN);
      expect(await entries()).toBe(before);
      // The server's answer to an unknown token, not the page's own "open the link again".
      await send(page);
      await expect(page.locator(answer)).toBeVisible();
    });

  test("[P5-14] a second link in the same tab can be pressed at once, even while the first one's press is on its way", async ({
    page,
  }) => {
    await openLink(page, "/my-data/download", ID, UNKNOWN_TOKEN);
    // Each form the page lets go is noted and held back, as a request on its way (the page stays, as for a download).
    await page.evaluate(() => {
      const sent: string[] = [];
      (window as unknown as { __sent: string[] }).__sent = sent;
      window.addEventListener("submit", (e) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        const token = new FormData(e.target as HTMLFormElement).get("token");
        sent.push(typeof token === "string" ? token : "none");
      });
    });
    const sent = () => page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
    const button = page.getByTestId("link-submit");
    await button.click();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    // One press = one request.
    await button.click({ force: true });
    expect(await sent()).toEqual([UNKNOWN_TOKEN]);

    const second = "B".repeat(43);
    await page.goto(`/my-data/download#${ID}.${second}`);
    await expect(page.locator('input[name="token"]')).toHaveValue(second);
    await expect(button).toHaveAttribute("aria-disabled", "false");
    await expect(page.getByTestId("link-pending-hint")).toHaveText("");
    await button.click();
    expect(await sent()).toEqual([UNKNOWN_TOKEN, second]);
  });

  test("the data download link downloads the zip with no session; a wrong token goes back with 'expired'", async ({
    page,
    createUser,
    shoot,
  }) => {
    test.setTimeout(90_000);
    const user = await createUser("e2e-dsar-link");
    const { requestId, token } = await readyExport(page, user.email);

    await openLink(page, "/my-data/download", requestId, token);
    await expect(page.getByRole("heading", { level: 1, name: "Download your data" })).toBeVisible();
    await shootWidths(page, shoot, "data-download");
    const download = page.waitForEvent("download");
    await page.getByTestId("link-submit").click();
    expect((await download).suggestedFilename()).toMatch(ZIP_NAME);
    await expect(page.getByTestId("link-pending-hint")).toContainText("download should start");
    // The page stays (the answer was the file), and its address never held the token.
    await expect(page).toHaveURL(/\/my-data\/download$/);

    await openLink(page, "/my-data/download", requestId, UNKNOWN_TOKEN);
    await page.getByTestId("link-submit").click();
    await expect(page).toHaveURL(/\/my-data\/download\?data=expired$/);
    await expect(page.getByTestId("link-result")).toHaveAttribute("data-result", "expired");
    await shootWidths(page, shoot, "data-download-expired");
  });

  test("Me shows the signed-in customer's ready export; Download counts one; a refusal comes back to Me", async ({
    page,
    signInAs,
    shoot,
  }) => {
    // Eleven loads and shots on WebKit (~50 s alone), with room for a slow reveal (KI-322).
    test.setTimeout(150_000);
    const me = await signInAs("customer");
    await page.goto("/me");
    await expect(page.getByTestId("me-export-notice")).toHaveCount(0);

    await readyExport(page, me.email);
    await page.goto("/me");
    const notice = page.getByTestId("me-export-notice");
    await expect(notice).toContainText("Your data is ready");
    await expect(notice).toContainText("5 downloads left.");
    await shootWidths(page, shoot, "me-export-ready");
    // Privacy and data shows the same notice above the button that asks for a new copy: two names, two things.
    await page.goto("/me/privacy");
    // Roles are found only once React reveals the streamed page; Linux WebKit can be 6 s late (KI-322).
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Download my data", exact: true })).toHaveCount(
      1,
    );
    await expect(page.getByTestId("me-export-download")).toHaveText("Download my data");
    await expect(page.getByTestId("privacy-export-ask")).toHaveText("Ask for a new copy");
    await shootWidths(page, shoot, "me-privacy-export-ready");
    await page.goto("/me");
    await expect(page.getByTestId("me-export-download")).toBeVisible({ timeout: 15_000 });
    const download = page.waitForEvent("download");
    await page.getByTestId("me-export-download").click();
    expect((await download).suggestedFilename()).toMatch(ZIP_NAME);
    await page.reload();
    await expect(page.getByTestId("me-export-notice")).toContainText("4 downloads left.");

    await page.goto("/me?data=expired");
    await expect(page.getByTestId("me-export-refused")).toContainText("expired");
  });
});
