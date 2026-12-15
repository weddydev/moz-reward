import { TOTP } from "otpauth";
import { expect, test, testApiHeaders } from "./support/test";

// P5-07 step E (plan row 7, Q7) on the production build: the sealed break-glass owner signs in through the real staff
// sign-in page (password, then code), lands on the admin console without the passkey enrolment owners get (exempt),
// sees the "Break-glass session" banner with its 30-minute end on every admin page, and its own row on the Team page
// is sealed (badge, no Manage). One project only: an environment holds one break-glass account (a partial unique
// index), and every project shares the E2E database. The alert and audit rows are proven in
// tests/integration/break-glass.test.ts.
// Screenshots: .artifacts/screens/P5-07 (admin overview and team at 1440 and 320).

test.skip(
  () => test.info().project.name !== "chromium",
  "one break-glass account per environment: chromium project only",
);

type Created = { userId: string; email: string; password: string; totpSecret?: string };

test("[P5-07] the break-glass owner signs in with password + code, sees the session banner, and its team row is sealed", async ({
  page,
  shoot,
}) => {
  const res = await page.request.post("/api/test/user", {
    data: { label: "e2e-break-glass", totp: true, breakGlass: true },
    headers: testApiHeaders(),
  });
  expect(res.status(), "break-glass test user").toBe(200);
  const user = (await res.json()) as Created;
  const totp = new TOTP({ secret: user.totpSecret ?? "", digits: 6, period: 30 });

  await page.goto("/staff/sign-in?returnTo=/admin");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Continue" }).click();
  const code = page.getByLabel("6-digit code from your authenticator app");
  await expect(code).toBeVisible();
  // The next period's code: never the enrolment code again (the server accepts ±1 period).
  await code.fill(totp.generate({ timestamp: Date.now() + 30_000 }));
  const signedInAt = Date.now();
  await page.getByRole("button", { name: "Verify" }).click();

  // Exempt from the owner passkey rule: the admin console, not the enrolment page.
  await expect(page).toHaveURL(/\/admin$/);
  const banner = page.getByTestId("break-glass-banner");
  await expect(banner).toContainText("Break-glass session.");
  await expect(banner).toContainText("The developers were alerted when you signed in.");
  const ends = await banner.locator("time").getAttribute("datetime");
  const endsMs = new Date(ends ?? "").getTime();
  expect(endsMs - signedInAt).toBeGreaterThan(28 * 60_000);
  expect(endsMs - signedInAt).toBeLessThanOrEqual(30 * 60_000 + 1_000);

  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await shoot(`break-glass-overview-${String(width)}`);
  }

  await page.goto("/admin/team");
  await expect(page.getByTestId("break-glass-banner")).toBeVisible();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const self = page.locator(`[data-testid="team-member-row"][data-user-id="${user.userId}"]`);
    await expect(self.getByTestId("team-member-break-glass")).toHaveText("Break-glass");
    await expect(self.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
    await shoot(`break-glass-team-${String(width)}`, { fullPage: true });
  }
});
