import { TOTP } from "otpauth";
import { expect, test, testApiHeaders } from "./support/test";
import type { APIResponse } from "@playwright/test";

// P5-07 step E (plan row 7, Q7) on the production build: the sealed break-glass owner signs in through the real staff
// sign-in page (password, then code), lands on the admin console without the passkey enrolment owners get (exempt),
// sees the "Break-glass session" banner with its 30-minute end on every admin page, and its own row on the Team page
// is sealed (badge, no Manage). One project only: an environment holds one break-glass account (a partial unique
// index), and every project shares the E2E database. The alert and audit rows are proven in
// tests/integration/break-glass.test.ts.
// Screenshots: .artifacts/screens/P5-07 (admin overview and team at 1440 and 320).
// Step E2 (E review MED-3): the 30-minute limit as a client sees it (cookie Max-Age, refusal after 30 min) lives here,
// not in security-conformance.spec.ts, which runs in every project (one break-glass account per environment).

test.skip(
  () => test.info().project.name !== "chromium",
  "one break-glass account per environment: chromium project only",
);

// Each test makes (and so replaces) the environment's one break-glass account: never two at once.
test.describe.configure({ mode: "serial" });

type Created = { userId: string; email: string; password: string; totpSecret?: string };

/** The Max-Age of the last session-token Set-Cookie of a response (browsers apply them in order). */
function sessionMaxAge(res: APIResponse): number | null {
  const last = res
    .headersArray()
    .filter(
      (h) =>
        h.name.toLowerCase() === "set-cookie" && /session_token=/.test(h.value.split(";")[0] ?? ""),
    )
    .at(-1);
  const attr = last?.value
    .split(";")
    .map((a) => a.trim().toLowerCase())
    .find((a) => a.startsWith("max-age="));
  return attr ? Number(attr.slice("max-age=".length)) : null;
}

test("[P5-07] E2 MED-3: the break-glass cookie lives at most 30 minutes and the session stops working after 30 minutes", async ({
  request,
  baseURL,
}) => {
  const res = await request.post("/api/test/user", {
    data: { label: "e2e-break-glass-age", totp: true, breakGlass: true },
    headers: testApiHeaders(),
  });
  expect(res.status(), "break-glass test user").toBe(200);
  const user = (await res.json()) as Created;
  const origin = { origin: new URL(baseURL ?? "http://localhost:3100").origin };
  const first = await request.post("/api/auth/sign-in/email", {
    data: { email: user.email, password: user.password },
    headers: origin,
  });
  expect(((await first.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
  const code = new TOTP({ secret: user.totpSecret ?? "", digits: 6, period: 30 }).generate();
  const verified = await request.post("/api/auth/two-factor/verify-totp", {
    data: { code },
    headers: origin,
  });
  expect(verified.status()).toBe(200);
  const maxAge = sessionMaxAge(verified);
  expect(maxAge).not.toBeNull();
  expect(maxAge ?? 0).toBeLessThanOrEqual(30 * 60);
  expect(maxAge ?? 0).toBeGreaterThan(30 * 60 - 60);

  const rename = () =>
    request.post("/api/auth/update-user", { data: { name: "Break-glass admin" }, headers: origin });
  const age = async (createdAgoMs: number) => {
    const aged = await request.post("/api/test/age-sessions", {
      data: { userId: user.userId, createdAgoMs },
      headers: testApiHeaders(),
    });
    expect(aged.status()).toBe(200);
  };
  await age(30 * 60_000 - 60_000);
  expect((await rename()).status()).toBe(200);
  await age(30 * 60_000 + 60_000);
  expect((await rename()).status()).toBe(403);
});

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
  // The session is created on the server somewhere between the click and the redirect (a slow verify can take
  // over a second), so the end time is bracketed by both, never measured from the click alone.
  const beforeVerify = Date.now();
  await page.getByRole("button", { name: "Verify" }).click();

  // Exempt from the owner passkey rule: the admin console, not the enrolment page.
  await expect(page).toHaveURL(/\/admin$/);
  const afterVerify = Date.now();
  const banner = page.getByTestId("break-glass-banner");
  await expect(banner).toContainText("Break-glass session.");
  await expect(banner).toContainText("The developers were alerted when you signed in.");
  const ends = await banner.locator("time").getAttribute("datetime");
  const endsMs = new Date(ends ?? "").getTime();
  expect(endsMs).toBeGreaterThanOrEqual(beforeVerify + 30 * 60_000 - 1_000);
  expect(endsMs).toBeLessThanOrEqual(afterVerify + 30 * 60_000 + 1_000);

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
