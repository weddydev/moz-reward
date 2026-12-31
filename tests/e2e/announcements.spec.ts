import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P3-08 on the production build: the Announcements page. Staff read the history with no controls; the owner composes
 * (the server's field errors shown), schedules one (quiet-hours note, the quota line), cancels it (slot back), sends
 * one now, and loses the composer when the plan is restricted (C-141). The cap's concurrency, the send job, consent
 * at send time, DST days and the authz walls are the unit and integration suites'.
 */
const SERVER_MS = 15_000;
const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );

async function atSizes(page: Page, shot: (w: number) => Promise<unknown>): Promise<void> {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shot(w);
  }
}

test("[P3-08] compose, schedule, cancel and send now; staff read-only; a restricted plan locks it", async ({
  page,
  signInAs,
  shoot,
  browserName,
  isMobile,
}) => {
  // KI-10: six full-page shot sets on a frame-starved WebKit/phone project.
  test.setTimeout(180_000);
  // Six shot sets (eighteen full-page shots, the 1440 ones at DPR 3 on iphone14), ~15 clicks at 5–8 s each and three
  // contexts: on CI iphone14 every run took 211–234 s against a budget of 180 s plus the resize waits (~224 s), so the
  // journey stopped wherever the budget ran out (KI-10; spec-repeat 48711876307, 2 of 10, in `hydrated()` after the
  // last goto or reload, no hang). An end-state limit, not a timing check.
  if (browserName === "webkit" || isMobile) test.setTimeout(300_000);
  const tag = unique();
  const { shopId } = await post<{ shopId: string }>(page, "shop", {
    status: "active",
    name: `Brew & Bloom ${tag}`,
    details: true,
    programme: "sample",
  });
  const offerTitle = `Free cookie ${tag}`;
  await post(page, "offers", { shopId, offers: [{ title: offerTitle }] });

  // Staff: the history only.
  await signInAs("staff", { shopId });
  await page.goto("/dashboard/announcements");
  await hydrated(page);
  await expect(page.getByTestId("announcements-read-only")).toBeVisible();
  await expect(page.getByTestId("announcement-compose")).toHaveCount(0);
  await expect(page.getByTestId("announcements-history")).toContainText("No announcements yet");

  // Owner.
  await signInAs("owner", { shopId });
  await page.goto("/dashboard/announcements");
  await hydrated(page);
  const form = page.getByTestId("announcement-compose");
  const toasts = page.getByRole("region", { name: "Notifications" });
  const rows = page.getByTestId("announcement");
  await expect(page.getByTestId("announcement-quota")).toContainText("2 of 2 left");
  // P3-14 (human, 8 Dec): no slot used yet → no "Used:" line.
  await expect(page.getByTestId("announcement-quota-used")).toHaveCount(0);
  await atSizes(page, (w) => shoot(`compose-empty-${String(w)}`));
  await page.setViewportSize({ width: 1440, height: 900 });

  // The server's answers show on the fields.
  await form.getByTestId("announcement-submit").click();
  await expect(form).toContainText("Add a title.", { timeout: SERVER_MS });
  await expect(form).toContainText("Add a message.");

  // Schedule one for tonight (quiet hours: said before sending), linked to the running offer.
  await form.getByTestId("announcement-title").fill(`Live music on Friday ${tag}`);
  await form.getByTestId("announcement-body").fill("Join us from 7pm\nfor live jazz.");
  await expect(form.getByTestId("announcement-preview")).toContainText(
    `Brew & Bloom ${tag}: Join us from 7pm for live jazz.`,
  );
  await form.getByTestId("announcement-offer").selectOption({ label: offerTitle });
  // P3-C close S2: the owner can make it 18+ only.
  const adultsOnly = form.getByRole("switch", { name: "18+ only" });
  await adultsOnly.click();
  await expect(adultsOnly).toBeChecked();
  await form.getByRole("radio", { name: "Schedule" }).click();
  const day = form.getByTestId("announcement-day");
  const time = form.getByTestId("announcement-time");
  await expect(day).not.toHaveValue("");
  const tomorrow = await page.evaluate(() => {
    const d = new Date(Date.now() + 86_400_000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
  });
  await day.fill(tomorrow);
  await time.fill("22:30");
  await expect(form.getByTestId("announcement-quiet")).toContainText("quiet hours");
  await time.fill("18:00");
  await expect(form.getByTestId("announcement-quiet")).toHaveCount(0);
  await atSizes(page, (w) => shoot(`compose-filled-${String(w)}`));
  await page.setViewportSize({ width: 1440, height: 900 });
  await form.getByTestId("announcement-submit").click();
  await expect(toasts.getByText(/^Scheduled for .*, 18:00\.$/)).toBeVisible({ timeout: SERVER_MS });
  await expect(rows).toHaveCount(1, { timeout: SERVER_MS });
  await expect(rows.first()).toHaveAttribute("data-status", "scheduled");
  await expect(rows.first()).toContainText("links to an offer");
  await expect(rows.first()).toContainText("18+ only");
  await expect(page.getByTestId("announcement-quota")).toContainText("1 of 2 left");
  // P3-14: the owner sees who used the slot (a name, never an email) and when. A date in another year carries that year (KI-277).
  const used = page.getByTestId("announcement-quota-used");
  await expect(used).toHaveText(
    /^Used: [^@]+ \(announcement\), \d{1,2} [A-Z][a-z]{2}(?: \d{4})?, 18:00$/,
  );
  await atSizes(page, (w) => shoot(`history-scheduled-${String(w)}`));
  await page.setViewportSize({ width: 1440, height: 900 });

  // A time already past is refused with the rule's words.
  await form.getByTestId("announcement-title").fill(`Too late ${tag}`);
  await form.getByTestId("announcement-body").fill("This one is in the past.");
  await form.getByRole("radio", { name: "Schedule" }).click();
  const yesterday = await page.evaluate(() =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(
      new Date(Date.now() - 86_400_000),
    ),
  );
  await form.getByTestId("announcement-day").fill(yesterday);
  await form.getByTestId("announcement-time").fill("12:00");
  await form.getByTestId("announcement-submit").click();
  await expect(form).toContainText("That time has already passed.", { timeout: SERVER_MS });
  await expect(rows).toHaveCount(1);

  // Cancel the scheduled one: its slot is free again.
  await rows.first().getByTestId("announcement-cancel").click();
  await expect(toasts.getByText("Cancelled. Its slot is free again.")).toBeVisible({
    timeout: SERVER_MS,
  });
  await expect(rows.first()).toHaveAttribute("data-status", "cancelled", { timeout: SERVER_MS });
  await expect(rows.first().getByTestId("announcement-cancel")).toHaveCount(0);
  await expect(page.getByTestId("announcement-quota")).toContainText("2 of 2 left");

  // Send one now.
  await form.getByRole("radio", { name: "Send now" }).click();
  await form.getByTestId("announcement-submit").click();
  await expect(toasts.getByText("Sending to your members now.")).toBeVisible({
    timeout: SERVER_MS,
  });
  await expect(rows).toHaveCount(2, { timeout: SERVER_MS });
  // Newest send time first: tomorrow's cancelled one stays on top.
  const sentNow = rows.filter({ hasText: `Too late ${tag}` });
  await expect(sentNow).toContainText(/Going out now|Sent|Sending/);
  await expect(rows.first()).toHaveAttribute("data-status", "cancelled");
  await expect(page.getByTestId("announcement-quota")).toContainText("1 of 2 left; next frees");
  await atSizes(page, (w) => shoot(`history-${String(w)}`));
  await page.setViewportSize({ width: 1440, height: 900 });

  // P3-C close QA Q6: scheduling a second notice uses the last slot: Send now is off, and says why.
  await form.getByRole("radio", { name: "Schedule" }).click();
  await form.getByTestId("announcement-title").fill(`Quiz night ${tag}`);
  await form.getByTestId("announcement-body").fill("Teams of four, from 8pm.");
  await form.getByTestId("announcement-day").fill(tomorrow);
  await form.getByTestId("announcement-time").fill("19:00");
  await form.getByTestId("announcement-submit").click();
  await expect(toasts.getByText(/^Scheduled for .*, 19:00\.$/)).toBeVisible({ timeout: SERVER_MS });
  await expect(page.getByTestId("announcement-quota")).toContainText("0 of 2 left", {
    timeout: SERVER_MS,
  });
  await expect(form.getByRole("radio", { name: "Send now" })).toBeDisabled();
  await expect(form.getByTestId("announcement-none-left")).toBeVisible();
  await expect(form.getByTestId("announcement-submit")).toHaveText("Schedule");
  await atSizes(page, (w) => shoot(`none-left-${String(w)}`));
  await page.setViewportSize({ width: 1440, height: 900 });

  // P3-C close QA Q5: a stale Cancel (cancelled in a second tab) names what happened and shows the real state.
  const quiz = rows.filter({ hasText: `Quiz night ${tag}` });
  const other = await page.context().newPage();
  await other.goto("/dashboard/announcements");
  await hydrated(other);
  await other
    .getByTestId("announcement")
    .filter({ hasText: `Quiz night ${tag}` })
    .getByTestId("announcement-cancel")
    .click();
  await expect(
    other
      .getByRole("region", { name: "Notifications" })
      .getByText("Cancelled. Its slot is free again."),
  ).toBeVisible({ timeout: SERVER_MS });
  await other.close();
  await quiz.getByTestId("announcement-cancel").click();
  await expect(toasts.getByText("This one was already cancelled.")).toBeVisible({
    timeout: SERVER_MS,
  });
  await expect(quiz).toHaveAttribute("data-status", "cancelled", { timeout: SERVER_MS });
  await expect(page.getByTestId("announcement-quota")).toContainText("1 of 2 left");
  await expect(form.getByRole("radio", { name: "Send now" })).toBeEnabled();
  await expect(form.getByTestId("announcement-none-left")).toHaveCount(0);

  // A new offer tells members on publish unless the owner switches it off (P3-04 notify, through the same cap).
  await page.goto("/dashboard/offers/new");
  await hydrated(page);
  await expect(page.getByTestId("offer-notify")).toContainText("Tell your members");
  await expect(page.getByTestId("offer-notify")).toContainText(
    "to members who said yes to your offers",
  );
  await expect(page.getByTestId("offer-notify").getByRole("switch")).toBeChecked();
  await page.goto("/dashboard/announcements");
  await hydrated(page);

  // A restricted plan: no composing (C-141); the history stays.
  await post(page, "shop-status", { shopId, status: "restricted" });
  await page.reload();
  await hydrated(page);
  await expect(page.getByTestId("announcements-locked")).toBeVisible();
  await expect(form.getByTestId("announcement-title")).toBeDisabled();
  await expect(rows).toHaveCount(3);
});
