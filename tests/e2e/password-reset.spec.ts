import { TOTP } from "otpauth";
import { linkTabKey } from "./support/keys";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P5-14 on the production build (docs/plans/fu-A-pwreset.md, step C): a shop team member who forgot their password asks
 * for a link, chooses a new one, is signed out everywhere and signs in with it and their code. The token stays in the
 * browser: gone from the address bar at once, in no request but the one that uses it. Who may have a link, every limit,
 * mail and audit row: tests/integration/password-reset*.test.ts. Screenshots 320, 390 and 1440 (.artifacts/screens/P5-14).
 */

const NEW_PASSWORD = "quiet-harbour-lantern-58";
const BREACHED = "password123456"; // on the test environment's breach list
const UNKNOWN_TOKEN = "A".repeat(43);
const SEND = "Email me a link";
const SAVE = "Save new password";

const code = (secret: string | undefined, at = Date.now()): string =>
  new TOTP({ secret: secret ?? "", digits: 6, period: 30 }).generate({ timestamp: at });

async function shootWidths(p: Page, name: string): Promise<void> {
  const before = p.viewportSize();
  await p.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [320, 390, 1440]) {
    await p.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const overflow = await p.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${name} at ${String(width)}`).toBeLessThanOrEqual(0);
    await p.screenshot({
      path: `.artifacts/screens/P5-14/pwreset-${name}-${String(width)}--${test.info().project.name}.png`,
      fullPage: true,
      animations: "disabled",
      caret: "initial",
    });
  }
  if (before) await p.setViewportSize(before);
}

async function ask(p: Page, email: string): Promise<void> {
  await p.getByLabel("Email").fill(email);
  await p.getByRole("button", { name: SEND }).click();
}

/** The worker's mail (no worker in E2E). The request's own work runs after its answer: asked until the row is there. */
async function mailLink(p: Page, email: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const res = await p.request.post("/api/test/password-reset-mail", {
          data: { email },
          headers: testApiHeaders(),
        });
        return res.json() as Promise<unknown>;
      },
      { timeout: 15_000 },
    )
    .toEqual({ sent: 1 });
}

async function openLink(p: Page, link: string): Promise<void> {
  await p.goto("about:blank"); // a fresh load, as from an email
  await p.goto(link);
  await expect(p.getByRole("button", { name: SAVE })).toBeEnabled();
  expect(new URL(p.url()).hash).toBe("");
}

async function choose(p: Page, password: string): Promise<void> {
  await p.getByLabel("New password").fill(password);
  await p.getByLabel("Type it again").fill(password);
  await p.getByRole("button", { name: SAVE }).click();
}

async function signIn(p: Page, email: string, password: string): Promise<void> {
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Password").fill(password);
  await p.getByRole("button", { name: "Continue" }).click();
}

test.describe("[P5-14] a forgotten password", () => {
  test("ask → mail → a new password → signed out everywhere → signed in with it and the code; the link works once", async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
  }) => {
    // Two devices, a mail and two sign-ins: Linux WebKit needs the room (KI-10).
    test.setTimeout(240_000); // 2.6 min on a busy Linux WebKit (KI-393)
    const owner = await signInAs("owner", { totp: true });
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/);

    const theirs = await newClientContext(browser, baseURL ?? "");
    try {
      const p = await theirs.newPage();
      const requests: { url: string; headers: string; body: string }[] = [];
      p.on("request", (r) => {
        requests.push({
          url: r.url(),
          headers: JSON.stringify(r.headers()),
          body: r.postData() ?? "",
        });
      });
      await p.goto("/staff/sign-in");
      await p.getByRole("link", { name: "Forgotten your password?" }).click();
      await expect(p).toHaveURL(/\/staff\/forgot-password$/);
      await ask(p, owner.email);
      await expect(p.getByTestId("password-link-sent")).toBeFocused();
      await mailLink(p, owner.email);
      const message = await mail.latestTo(owner.email);
      expect(message.subject).toBe("Choose a new password for Moz Rewards");
      const link = mail.firstLink(message.text) ?? "";
      expect(link).toMatch(/\/staff\/reset-password#[A-Za-z0-9_-]{43}$/);
      const token = new URL(link).hash.slice(1);

      await openLink(p, link);
      // The router has its own copy of the address from the load, token included, and writes it back with its next
      // update: a refresh must not bring the token back.
      const refreshed = p.waitForResponse((r) => r.request().headers()["rsc"] === "1");
      await p.evaluate(() => {
        (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh();
      });
      await (await refreshed).finished();
      await p.evaluate(
        () =>
          new Promise<void>((done) => {
            setTimeout(done, 500);
          }),
      );
      expect(p.url()).not.toContain("#");
      // A refused password: the link still works.
      await choose(p, BREACHED);
      await expect(p.getByLabel("New password")).toHaveAccessibleDescription(
        "This password has appeared in a data breach. Please choose a different one.",
      );
      await expect(p.getByLabel("New password")).toBeFocused();
      expect(p.url()).not.toContain("#");
      // Opening it changed nothing: the other device is still signed in.
      await page.reload();
      await expect(page).toHaveURL(/\/dashboard$/);

      await choose(p, NEW_PASSWORD);
      await expect(p).toHaveURL(/\/staff\/sign-in\?changed=1$/, { timeout: 15_000 });
      await expect(p.getByTestId("password-changed-notice")).toContainText(
        "Your password is changed and you're signed out everywhere.",
      );
      const withToken = requests.filter((r) => `${r.url}${r.headers}${r.body}`.includes(token));
      expect(withToken).toHaveLength(2); // the refused password and the one that was saved
      for (const r of withToken) {
        expect(`${r.url}${r.headers}`).not.toContain(token);
        expect(new URL(r.url).pathname).toBe("/staff/reset-password");
      }

      // Everywhere: the device that was signed in is out, and the link signed nobody in.
      await page.goto("/dashboard");
      await expect(page).toHaveURL(/\/staff\/sign-in\?returnTo=/);
      const tab = await theirs.newPage();
      for (const portal of ["/dashboard", "/admin", "/me"]) {
        await tab.goto(portal);
        await expect(tab).toHaveURL(/\/sign-in\?returnTo=/);
      }
      await tab.close();

      // Straight on, on the page the new password led to, as people do.
      await signIn(p, owner.email, owner.password ?? "");
      await expect(p.locator("form").getByRole("alert")).toHaveText(
        "Email or password is incorrect.",
      );
      await signIn(p, owner.email, NEW_PASSWORD);
      const field = p.getByLabel("6-digit code from your authenticator app");
      await expect(field).toBeVisible({ timeout: 15_000 });
      // The password alone still opens nothing.
      const half = await theirs.newPage();
      await half.goto("/dashboard");
      await expect(half).toHaveURL(/\/staff\/sign-in/);
      await half.close();
      await field.fill(code(owner.totpSecret, Date.now() + 30_000));
      await p.getByRole("button", { name: "Verify" }).click();
      await expect(p).toHaveURL(/\/dashboard$/, { timeout: 15_000 });

      // The same link again, on the first device: dead, and it changes nothing.
      await openLink(page, link);
      await choose(page, "another-quiet-harbour-59");
      await expect(page.getByTestId("password-link-dead")).toHaveText(
        "This link no longer works. Ask for a new one.",
      );
      await expect(page.getByTestId("password-link-dead")).toBeFocused();
      await shootWidths(page, "dead");
      await p.reload();
      await expect(p).toHaveURL(/\/dashboard$/);
    } finally {
      await theirs.close();
    }
  });

  test("the same answer for a known and an unknown address; the unknown one gets no mail", async ({
    page,
    signInAs,
    mail,
  }) => {
    const { email: known } = await signInAs("owner", { totp: true });
    await page.context().clearCookies();
    const unknown = uniqueEmail("e2e-pwreset-unknown");
    const answers: { status: number; headers: unknown; body: string; text: string }[] = [];
    /** Every header but those that differ between any two requests. */
    const stable = (h: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(h)
          .filter(([name]) => !["date", "x-request-id", "content-security-policy"].includes(name))
          .sort(),
      );
    for (const email of [unknown, known]) {
      await page.goto("/staff/forgot-password");
      const answer = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/staff/forgot-password"),
      );
      await ask(page, email);
      const res = await answer;
      const sent = page.getByTestId("password-link-sent");
      await expect(sent).toContainText("If that address belongs to a shop team account");
      await expect(page.locator("main")).not.toContainText(email);
      answers.push({
        status: res.status(),
        headers: stable(await res.allHeaders()),
        body: await res.text(),
        text: await sent.innerText(),
      });
    }
    expect(answers[0]).toEqual(answers[1]);
    // The known one's mail comes after the unknown one's request: by then nothing went to that address.
    await mailLink(page, known);
    await mail.latestTo(known);
    expect(await mail.countTo(unknown)).toBe(0);
  });

  test("used in a browser signed in as someone else: they stay signed in; a sign-in begun with the old password can't be finished", async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
  }) => {
    test.setTimeout(240_000); // two devices, a mail and two forms; 2 min on a busy Linux WebKit (KI-10, KI-393)
    const owner = await signInAs("owner", { totp: true });
    await signInAs("staff"); // this browser is now a colleague's
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/);

    const thief = await newClientContext(browser, baseURL ?? "");
    try {
      const t = await thief.newPage();
      await t.goto("/staff/sign-in");
      await signIn(t, owner.email, owner.password ?? "");
      const field = t.getByLabel("6-digit code from your authenticator app");
      await expect(field).toBeVisible({ timeout: 15_000 });

      const asks = await thief.newPage();
      await asks.goto("/staff/forgot-password");
      await ask(asks, owner.email);
      await expect(asks.getByTestId("password-link-sent")).toBeVisible({ timeout: 15_000 });
      await mailLink(asks, owner.email);
      const link = mail.firstLink((await mail.latestTo(owner.email)).text) ?? "";
      await asks.close();

      await openLink(page, link);
      await choose(page, NEW_PASSWORD);
      await expect(page).toHaveURL(/\/staff\/sign-in\?changed=1$/, { timeout: 15_000 });
      await expect(page.getByTestId("password-changed-notice")).toBeVisible();
      await page.goto("/dashboard");
      await expect(page).toHaveURL(/\/dashboard$/);

      // The right code, after the old password: the half-finished sign-in ended with the reset.
      await field.fill(code(owner.totpSecret, Date.now() + 30_000));
      await t.getByRole("button", { name: "Verify" }).click();
      await expect(t.locator("form").getByRole("alert")).toBeVisible();
      await t.goto("/dashboard");
      await expect(t).toHaveURL(/\/staff\/sign-in\?returnTo=/);
    } finally {
      await thief.close();
    }
  });

  test("asking: a wrong address, then too many tries, each said in words", async ({ page }) => {
    test.slow(); // five requests and four rounds of screenshots
    await page.goto("/staff/forgot-password");
    await expect(page.getByRole("button", { name: SEND })).toBeEnabled();
    await shootWidths(page, "ask");
    await ask(page, "not-an-email");
    const field = page.getByLabel("Email");
    await expect(field).toHaveAccessibleDescription(
      "Enter a valid email address, like name@example.com.",
    );
    await expect(field).toBeFocused();
    await shootWidths(page, "ask-invalid");

    // Three an hour for one address from one network (known or not); the fourth is refused.
    const email = uniqueEmail("e2e-pwreset-often");
    for (let i = 0; i < 3; i += 1) {
      await ask(page, email);
      await expect(page.getByTestId("password-link-sent")).toBeVisible({ timeout: 15_000 });
      if (i === 0) await shootWidths(page, "sent");
      await page.getByRole("button", { name: "Ask again" }).click();
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(email);
    }
    await ask(page, email);
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      /^Too many attempts\. Please try again in .+\.$/,
    );
    await shootWidths(page, "ask-too-many");
  });

  test("the link's page: no token, a broken one, another link in the same tab, and passwords refused before sending", async ({
    page,
  }) => {
    test.slow(); // five rounds of screenshots
    await page.goto("/staff/reset-password");
    await expect(page.getByTestId("password-link-missing")).toContainText(
      "Open the link from your email again.",
    );
    await shootWidths(page, "missing");
    // Only the fragment changes: no load, so the page reads it where it stands.
    await page.goto(`/staff/reset-password#${UNKNOWN_TOKEN}`);
    await expect(page.getByLabel("New password")).toBeVisible();
    await expect.poll(() => page.url()).not.toContain("#");
    await shootWidths(page, "choose");

    await choose(page, "eleven-char");
    await expect(page.getByLabel("New password")).toHaveAccessibleDescription(
      "Use between 12 and 128 characters.",
    );
    await shootWidths(page, "choose-short");
    await page.getByLabel("New password").fill(NEW_PASSWORD);
    await page.getByLabel("Type it again").fill(`${NEW_PASSWORD}!`);
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Type it again")).toHaveAccessibleDescription(
      "The passwords don't match.",
    );
    await expect(page.getByLabel("Type it again")).toBeFocused();
    await shootWidths(page, "choose-mismatch");

    // An unknown token gets the answer of every dead link, and a reload finds none.
    await choose(page, NEW_PASSWORD);
    await expect(page.getByTestId("password-link-dead")).toBeVisible();
    expect(page.url()).not.toContain("#");
    await page.reload();
    await expect(page.getByTestId("password-link-missing")).toBeVisible();
    await page.goto("about:blank");
    await page.goto("/staff/reset-password#broken");
    await expect(page.getByTestId("password-link-dead")).toBeVisible();
    // A broken one opened over a good one: the form is gone, so the message has the focus.
    await openLink(page, `/staff/reset-password#${UNKNOWN_TOKEN}`);
    await page.goto("/staff/reset-password#broken");
    await expect(page.getByTestId("password-link-dead")).toBeFocused();
    await page.getByRole("link", { name: "Ask for a new link" }).click();
    await expect(page).toHaveURL(/\/staff\/forgot-password$/);
  });

  test("the skip link keeps the link's token: the fields are next, and the form still sends", async ({
    page,
  }) => {
    await openLink(page, `/staff/reset-password#${UNKNOWN_TOKEN}`);
    await page.evaluate(() => {
      // Added after the page's own listener, so it runs after it; the wait leaves React time to draw. The event comes a
      // moment after the address changes: without this the test can finish on the page as it was before.
      // Added after the page's own listener, so it runs after it; the wait leaves React time to draw. The event says
      // where the link led: just after a load, Next's router may still write its clean address over `#main`.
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
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("New password")).toBeFocused();
    // The token went with the form: the server's answer is a dead link's, not the page's "open the link again".
    await choose(page, NEW_PASSWORD);
    await expect(page.getByTestId("password-link-dead")).toBeVisible();
  });

  test("the sign-in page says the password is changed, even to a browser signed in as someone else", async ({
    page,
    signInAs,
  }) => {
    await signInAs("staff");
    await page.goto("/staff/sign-in?changed=1");
    await expect(page.getByTestId("password-changed-notice")).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
    await shootWidths(page, "sign-in-changed");
    await page.goto("/staff/sign-in");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("both pages: no-store, no-referrer, noindex; reduced motion; without JavaScript they say so", async ({
    browser,
    baseURL,
    request,
  }) => {
    for (const path of ["/staff/forgot-password", "/staff/reset-password"]) {
      const h = (await request.get(path)).headers();
      expect(h["cache-control"], path).toBe("private, no-store");
      expect(h["referrer-policy"], path).toBe("no-referrer");
      expect(h["x-robots-tag"], path).toBe("noindex");
    }
    const noJs = await newClientContext(browser, baseURL ?? "", {
      javaScriptEnabled: false,
      reducedMotion: "reduce",
    });
    try {
      const p = await noJs.newPage();
      await p.goto("/staff/forgot-password");
      // A locator: getByText with a string never looks inside <noscript>.
      const note = p.locator("noscript p");
      await expect(note).toBeVisible();
      await expect(note).toContainText("Asking for a link needs JavaScript.");
      await expect(p.getByRole("button", { name: SEND })).toBeDisabled();
      await p.goto(`/staff/reset-password#${UNKNOWN_TOKEN}`);
      await expect(note).toBeVisible();
      await expect(note).toContainText("Choosing a new password needs JavaScript.");
      await expect(p.getByRole("button", { name: SAVE })).toBeDisabled();
    } finally {
      await noJs.close();
    }
    const calm = await newClientContext(browser, baseURL ?? "", { reducedMotion: "reduce" });
    try {
      const p = await calm.newPage();
      await p.goto("/staff/forgot-password");
      await ask(p, "not-an-email");
      const field = p.locator(".m-field");
      await expect(field).toHaveAttribute("data-state", "bad");
      const shaking = await field.evaluate(
        (el) =>
          el
            .getAnimations()
            .filter((a) =>
              (a.effect as KeyframeEffect)
                .getKeyframes()
                .some((k) => /translate/.test(String(k["transform"] ?? k["translate"] ?? ""))),
            ).length,
      );
      expect(shaking).toBe(0);
    } finally {
      await calm.close();
    }
  });
});

test.describe("[P5-14] a forgotten password, offline", () => {
  test.use({
    guardAllow: [
      /^(requestfailed: POST \S+\/staff\/(forgot|reset)-password |console: Failed to load resource)/,
    ],
  });

  test("both forms say so and can be sent again", async ({ page, context }) => {
    test.slow(); // two pages, each offline and back: 20 s and more on Linux WebKit (KI-393)
    const settled = async (): Promise<void> => {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading");
      await page.waitForLoadState("networkidle");
    };
    const alert = page.locator("form").getByRole("alert");
    await page.goto("/staff/forgot-password");
    await expect(page.getByRole("button", { name: SEND })).toBeEnabled();
    await settled();
    await context.setOffline(true);
    await ask(page, uniqueEmail("e2e-pwreset-offline"));
    await expect(alert).toHaveText(/offline|couldn't reach/i);
    await context.setOffline(false);
    await page.getByRole("button", { name: SEND }).click();
    await expect(page.getByTestId("password-link-sent")).toBeVisible({ timeout: 15_000 });

    await openLink(page, `/staff/reset-password#${UNKNOWN_TOKEN}`);
    await settled();
    await context.setOffline(true);
    await choose(page, NEW_PASSWORD);
    await expect(alert).toHaveText(/offline|couldn't reach/i);
    await shootWidths(page, "choose-offline");
    await context.setOffline(false);
    await page.getByRole("button", { name: SAVE }).click();
    await expect(page.getByTestId("password-link-dead")).toBeVisible({ timeout: 15_000 });
  });
});
