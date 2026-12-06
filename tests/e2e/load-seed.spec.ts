import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./support/test";
import type { BrowserContext } from "@playwright/test";

/**
 * P2-16 step H (design check "P2-16 H"): the load test's minted cookies, on the production build. A staff cookie
 * opens the dashboard (an MFA staff session); a customer cookie opens the Wallet and is refused on the dashboard.
 * The seed uses fixed ids, so one project runs it (parallel projects would seed and remove the same rows).
 */
type Tokens = {
  cookieName: string;
  staff: { role: string; cookie: string }[];
  customers: { cookie: string }[];
};

const run = (...args: string[]): void => {
  execFileSync(
    "pnpm",
    [
      "exec",
      "tsx",
      "--import",
      "./scripts/server-only-hook.mjs",
      "tests/e2e/support/load-seed-run.ts",
      ...args,
    ],
    { env: process.env, stdio: ["ignore", "ignore", "inherit"], timeout: 60_000 },
  );
};

let tokens: Tokens;
let dir: string;

test.describe("[P2-16] load seed cookies on the production build", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(({}, info) => {
    test.skip(info.project.name !== "chromium", "fixed-id seed: one project only");
    dir = mkdtempSync(path.join(tmpdir(), "moz-load-"));
    const file = path.join(dir, "tokens.json");
    run("seed", file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    tokens = JSON.parse(readFileSync(file, "utf8")) as Tokens;
  });

  test.afterAll(({}, info) => {
    if (info.project.name !== "chromium") return;
    run("remove");
    rmSync(dir, { recursive: true, force: true });
  });

  const useCookie = async (context: BrowserContext, value: string, baseURL: string) => {
    await context.addCookies([
      { name: tokens.cookieName, value, url: baseURL, httpOnly: true, sameSite: "Lax" },
    ]);
  };

  test("[P2-16] a staff cookie opens the dashboard as an MFA staff session", async ({
    page,
    baseURL,
  }) => {
    const owner = tokens.staff.find((s) => s.role === "owner");
    await useCookie(page.context(), owner?.cookie ?? "", baseURL ?? "");
    const res = await page.goto("/dashboard");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  });

  test("[P2-16] a customer cookie opens the Wallet and is refused on the dashboard", async ({
    page,
    baseURL,
  }) => {
    await useCookie(page.context(), tokens.customers[0]?.cookie ?? "", baseURL ?? "");
    const wallet = await page.goto("/wallet");
    expect(wallet?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe("/wallet");
    const dashboard = await page.context().request.get("/dashboard", { maxRedirects: 0 });
    expect([303, 307, 403]).toContain(dashboard.status());
    expect(dashboard.status()).not.toBe(200);
  });
});
