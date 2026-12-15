import { type CDPSession, type Page } from "@playwright/test";
import { TOTP } from "otpauth";
import { expect, test, testApiHeaders } from "./support/test";

// P5-07 step D (plan row 6; CARRIED C-16, C-118) on the production build, Chromium only: WebKit and Firefox have no
// virtual authenticator (DECISIONS 15 Dec "P5-07 D"; the real-device check is H-106). The CDP virtual authenticator
// stands in for Touch ID / Windows Hello: a resident key with user verification, presence simulated.
//  1. An admin owner without a passkey reaches only enrolment; adding one (after a TOTP step-up) opens /admin.
//  2. C-16: over a stale admin session, "Sign in with a passkey" signs in again (no password, no code).
//  3. C-118: a shop owner confirms the customer export with a passkey alone.
// Screenshots: .artifacts/screens/P5-07 (security page at 1440 and 320; the step-up dialog's passkey option).

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "CDP virtual authenticator: Chromium only",
);

type Session = { userId: string; email: string; shopId?: string; totpSecret?: string };

async function session(
  page: Page,
  data: { role: string; shopId?: string; totp?: boolean; passkey?: boolean },
): Promise<Session> {
  const res = await page.request.post("/api/test/session", { data, headers: testApiHeaders() });
  expect(res.status(), `test session for ${data.role}`).toBe(200);
  return (await res.json()) as Session;
}

async function virtualAuthenticator(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return cdp;
}

const codeOf = (secret: string | undefined): string =>
  new TOTP({ secret: secret ?? "", digits: 6, period: 30 }).generate();

/** The security page's Add: TOTP step-up, then the (virtual) authenticator's ceremony. */
async function addPasskey(page: Page, totpSecret: string | undefined): Promise<void> {
  await page.getByTestId("passkey-add").click();
  await page.getByTestId("passkey-add-step-up-code").fill(codeOf(totpSecret));
  await page.getByTestId("passkey-add-step-up-confirm").click();
  await expect(page.getByTestId("passkey-status")).toHaveText("Passkey added.");
  await expect(page.getByTestId("passkey-row")).toHaveCount(1);
}

test("[P5-07] an admin owner without a passkey reaches only enrolment; adding one opens the admin pages", async ({
  page,
  shoot,
}) => {
  test.setTimeout(90_000);
  await virtualAuthenticator(page);
  const owner = await session(page, { role: "admin_owner", totp: true, passkey: false });
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto("/admin");
  await expect(page).toHaveURL(/\/staff\/security\?passkey=required$/);
  await expect(page.getByTestId("passkey-required")).toContainText("Admin owners need a passkey");
  // Any admin page, not only the home: the gate is the same.
  await page.goto("/admin/audit");
  await expect(page).toHaveURL(/\/staff\/security\?passkey=required$/);
  await shoot("security-passkey-required-1440", { fullPage: false });

  await addPasskey(page, owner.totpSecret);
  // An owner's only passkey can't be removed here (HIGH-3).
  await expect(page.getByTestId("passkey-remove")).toHaveCount(0);
  await expect(page.getByTestId("passkey-last-owner")).toBeVisible();
  await shoot("security-passkey-added-1440", { fullPage: false });
  await page.setViewportSize({ width: 320, height: 720 });
  // A long sign-in email wraps inside the card: no sideways scroll at 320.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await shoot("security-passkey-added-320");

  await page.getByTestId("passkey-continue").click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/audit");
  await expect(page).toHaveURL(/\/admin\/audit/);
});

test("[P5-07] C-16: over a stale admin session, a passkey signs in again without the password or a code", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await virtualAuthenticator(page);
  const owner = await session(page, { role: "admin_owner", totp: true, passkey: false });
  await page.goto("/staff/security?passkey=required");
  await addPasskey(page, owner.totpSecret);

  // Admin sessions last 2 hours from sign-in: this one is now 3 hours old.
  const aged = await page.request.post("/api/test/age-sessions", {
    data: { userId: owner.userId, createdAgoMs: 3 * 3600 * 1000 },
    headers: testApiHeaders(),
  });
  expect(aged.ok()).toBe(true);
  await page.goto("/admin/audit");
  await expect(page).toHaveURL(/\/staff\/sign-in\?returnTo=/);

  await page.getByTestId("passkey-sign-in").click();
  await expect(page).toHaveURL(/\/admin\/audit/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("[P5-07] C-118: a shop owner confirms the customer export with a passkey alone", async ({
  page,
  request,
  shoot,
}) => {
  test.setTimeout(90_000);
  await virtualAuthenticator(page);
  // A customer who is a member, so the export has a row (as customers.spec.ts).
  const c = await request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  const { userId } = (await c.json()) as { userId: string };
  const shop = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      programme: "sample",
      memberUserId: userId,
    },
    headers: testApiHeaders(),
  });
  const { shopId } = (await shop.json()) as { shopId: string };
  const owner = await session(page, { role: "owner", shopId, totp: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/staff/security");
  await addPasskey(page, owner.totpSecret);

  await page.goto("/dashboard/customers");
  await page.getByTestId("customers-export").click();
  const dialog = page.getByTestId("export-dialog");
  await expect(dialog).toHaveAttribute("data-step", "code");
  await expect(page.getByTestId("export-passkey")).toBeVisible();
  await shoot("customers-export-passkey-1440", { fullPage: false });
  await page.getByTestId("export-passkey").click();
  await expect(dialog).toHaveAttribute("data-step", "preparing");
});
