import { TOTP } from "otpauth";
import { expect, openSignInLink, test, uniqueEmail } from "./support/test";

type SessionResponse = { user: { email: string }; session: { mfaVerified?: boolean } } | null;

test("[P0-06] customer signs in with an email link (Mailpit)", async ({ page, mail }) => {
  const email = uniqueEmail("e2e-customer");
  await page.goto("/sign-in?returnTo=%2Fwallet");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();

  const message = await mail.latestTo(email);
  const link = mail.firstLink(message.text);
  expect(link, "sign-in link in the email").toBeTruthy();

  await openSignInLink(page, link!);
  await expect(page).toHaveURL(/\/wallet$/);
  const session = (await (
    await page.request.get("/api/auth/get-session")
  ).json()) as SessionResponse;
  expect(session?.user.email).toBe(email);
  expect(session?.session.mfaVerified).toBe(false);
});

// Two focused tests rather than one long flow: under parallel WebKit load the combined enrolment + second
// sign-in ran past its 30 s budget (about 20 UI steps, each 1–3 s). Each half now has its own budget.
// P2-04 (C-07): an authenticator is turned on only under a staff invite (tests/e2e/staff.spec.ts walks that path).
test("[P0-06] staff with a password-only sign-in are sent to set up TOTP, which needs their invite link", async ({
  page,
  createUser,
}) => {
  const user = await createUser("e2e-staff");

  await page.goto("/staff/sign-in");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/staff\/security/);
  await expect(page.getByTestId("enrol-needs-invite")).toContainText(
    "Open the link from your email",
  );
  await expect(page.getByRole("button", { name: "Set up two-step verification" })).toHaveCount(0);
});

test("[P0-06] enrolled staff must enter a TOTP code, which creates an MFA-verified session", async ({
  page,
  createUser,
}) => {
  const user = await createUser("e2e-staff-2fa", { totp: true });
  const totp = new TOTP({ secret: user.totpSecret ?? "", digits: 6, period: 30 });

  await page.goto("/staff/sign-in");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Continue" }).click();
  const codeInput = page.getByLabel("6-digit code from your authenticator app");
  await expect(codeInput).toBeVisible();

  // Never replay the enrolment code, and never sleep: the server accepts ±1 period (better-auth
  // verifyTOTP window = 1), so use the *next* period's code, which always differs from the first.
  await codeInput.fill(totp.generate({ timestamp: Date.now() + 30_000 }));
  await page.getByRole("button", { name: "Verify" }).click();
  // No returnTo: /portal sends the user to their default portal (C-02). This password user has no shop
  // membership and no admin role, so that is the customer app.
  await expect(page).toHaveURL(/\/wallet$/);

  const session = (await (
    await page.request.get("/api/auth/get-session")
  ).json()) as SessionResponse;
  expect(session?.user.email).toBe(user.email);
  expect(session?.session.mfaVerified).toBe(true);
});
