import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { E2E_PORT } from "./support/server-env";
import { clientHeaders, expect, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, APIResponse } from "@playwright/test";

/**
 * W3 tests 5 and 6 (docs/plans/private-production.md §7): every address where a signed-out stranger could read shop
 * data, with production's lock on and off. The lock is read at run time, so the locked half starts its own
 * `next start` on the same build and database, with its own port and address, and stops it afterwards. What is
 * checked is the server's answer, the same for every browser: one project runs it, on the production build only.
 */
const LOCKED_PORT = E2E_PORT + 100 + Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const LOCKED_URL = `http://localhost:${String(LOCKED_PORT)}`;

// Before the locked half's own beforeAll, so a skipped project starts no server.
test.beforeAll(({}, info) => {
  test.skip(
    info.project.name !== "pixel7" ||
      process.env.E2E_MODE === "dev" ||
      Boolean(process.env.E2E_BASE_URL ?? process.env.PW_WS_ENDPOINT),
    "server answers: one project, local production build only",
  );
});

type Seeded = {
  /** What no stranger may read. */
  secrets: string[];
  shopName: string;
  shopCode: string;
  offerTitle: string;
  listingTitle: string;
  tagPath: string;
  /** Each address that names something real, with one of the same shape that names nothing. */
  known: [real: string, unknown: string][];
};

async function seed(request: APIRequestContext): Promise<Seeded> {
  const post = async <T>(action: string, data: unknown): Promise<T> => {
    const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
    expect(res.status(), action).toBe(200);
    return (await res.json()) as T;
  };
  const id = randomBytes(4).toString("hex");
  const shopName = `Hidden Bakery ${id}`;
  const offerTitle = `Hidden offer ${id}`;
  const listingTitle = `Hidden listing ${id}`;
  const sellerName = `Hidden seller ${id}`;
  const shop = await post<{ shopId: string; shopCode: string }>("shop", {
    status: "active",
    name: shopName,
    details: true,
  });
  const offers = await post<{ ids: string[] }>("offers", {
    shopId: shop.shopId,
    offers: [{ title: offerTitle }],
  });
  const market = await post<{ sellerCode: string; ids: string[] }>("market-listings", {
    sellerName,
    listings: [{ title: listingTitle, pricePence: 1_000, category: "home" }],
  });
  const tag = await post<{ publicId: string }>("nfc-tag", { shopId: shop.shopId });
  const tagPath = `/t/${tag.publicId}`;
  return {
    secrets: [shopName, offerTitle, listingTitle, sellerName],
    shopName,
    shopCode: shop.shopCode,
    offerTitle,
    listingTitle,
    tagPath,
    known: [
      [`/offers/${offers.ids[0] ?? ""}`, `/offers/${randomUUID()}`],
      [`/market/${market.ids[0] ?? ""}`, `/market/${randomUUID()}`],
      [`/market/sellers/${market.sellerCode}`, "/market/sellers/ZZZZZZ"],
      [`/s/${shop.shopCode}`, "/s/ZZZZZZ"],
      [`/s/${shop.shopCode}?src=nfc`, "/s/ZZZZZZ?src=nfc"],
      [tagPath, `/t/${randomBytes(10).toString("hex")}`],
    ],
  };
}

/** One request as its own visitor (own address, so no per-IP limit is met), not following redirects. */
const visit = (
  request: APIRequestContext,
  path: string,
  headers: Record<string, string> = {},
): Promise<APIResponse> =>
  request.get(path, { maxRedirects: 0, headers: { ...clientHeaders(), ...headers } });

test.describe("[P5-14] W3: the site is private", () => {
  test.describe.configure({ mode: "serial", timeout: 90_000 });
  test.use({ baseURL: LOCKED_URL });

  let server: ChildProcess | undefined;
  let stderr = "";

  test.beforeAll(async () => {
    server = spawn(
      process.execPath,
      [
        createRequire(__filename).resolve("next/dist/bin/next"),
        "start",
        "--port",
        String(LOCKED_PORT),
      ],
      {
        // The Playwright process already holds the E2E server's env (playwright.config.ts).
        env: {
          ...process.env,
          APP_URL: LOCKED_URL,
          SITE_ACCESS: "private",
          ACCESS_ALLOWLIST: "listed@test.moz.invalid",
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    server.stderr?.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-2_000);
    });
    await expect
      .poll(
        async () => {
          if (server?.exitCode !== null) throw new Error(`the locked server stopped: ${stderr}`);
          return fetch(`${LOCKED_URL}/api/health/live`).then(
            (r) => r.status,
            () => 0,
          );
        },
        { timeout: 60_000 },
      )
      .toBe(200);
  });

  test.afterAll(async () => {
    const running = server;
    if (!running || running.exitCode !== null) return;
    const gone = new Promise((resolve) => running.once("exit", resolve));
    running.kill("SIGTERM");
    const force = setTimeout(() => running.kill("SIGKILL"), 5_000);
    await gone;
    clearTimeout(force);
  });

  test("[P5-14] W3: signed out, no address gives a shop's data, however it is asked", async ({
    page,
    request,
    signInAs,
  }) => {
    const s = await seed(request);
    // A session that has ended: its cookie is still sent, and must count for nothing.
    await signInAs("customer");
    const cookies = await page.context().cookies(LOCKED_URL);
    const stale = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    expect(stale).toContain("session_token");
    expect((await visit(request, "/wallet", { cookie: stale })).status()).toBe(200);
    const out = await page.request.post("/api/auth/sign-out", {
      headers: { origin: LOCKED_URL },
      data: {},
    });
    expect(out.status()).toBe(200);

    const ways: Record<string, Record<string, string>> = {
      plain: {},
      "stale cookie": { cookie: stale },
      prefetch: { RSC: "1", "next-router-prefetch": "1" },
      "prefetch of a document": { "next-router-prefetch": "1" },
      RSC: { RSC: "1" },
    };
    const paths = [
      "/offers",
      "/market",
      ...s.known.map(([real]) => real),
      `/sign-in?returnTo=${encodeURIComponent(`/s/${s.shopCode}`)}`,
      "/sitemap.xml",
      "/robots.txt",
      "/join",
      "/",
    ];
    // Escaped spellings: this Next.js answers them 404 on its own; whatever it answers, no name may be in it.
    const escaped = ["/%6Fffers", "/%6Darket", `/%73/${s.shopCode}`];
    for (const [way, headers] of Object.entries(ways)) {
      for (const path of [...paths, ...escaped]) {
        const res = await visit(request, path, headers);
        expect(res.status(), `${path} (${way})`).toBeLessThan(escaped.includes(path) ? 500 : 400);
        const answer = `${JSON.stringify(res.headers())}\n${await res.text()}`;
        for (const secret of s.secrets) {
          expect(answer.includes(secret), `${path} (${way}) names "${secret}"`).toBe(false);
        }
        // A tag's address doesn't carry the shop's code, so the answer mustn't give it.
        if (path === s.tagPath) expect(answer.includes(s.shopCode), way).toBe(false);
      }
    }
  });

  test("[P5-14] W3: known and unknown addresses get one answer: the closed page", async ({
    request,
  }) => {
    const s = await seed(request);
    for (const [real, unknown] of s.known) {
      for (const cookie of ["", "better-auth.session_token=made.up"]) {
        const answers = [];
        for (const path of [real, unknown]) {
          const res = await visit(request, path, cookie ? { cookie } : {});
          const { pathname, searchParams } = new URL(res.headers().location ?? "/", LOCKED_URL);
          const back = searchParams.get("returnTo") ?? "";
          answers.push({
            status: res.status(),
            pathname,
            back: back === path ? "this address" : back,
          });
        }
        expect(answers[0], real).toMatchObject({ status: 307, pathname: "/not-open" });
        expect(answers[1], unknown).toEqual(answers[0]);
      }
    }
    for (const path of ["/offers", "/market", "/join"]) {
      const res = await visit(request, path);
      expect(res.status(), path).toBe(307);
      expect(res.headers().location, path).toBe(`/not-open?returnTo=${encodeURIComponent(path)}`);
    }
  });

  test("[P5-14] W3: what must stay open does", async ({ request }) => {
    for (const path of [
      "/",
      "/sign-in",
      "/staff/sign-in",
      "/staff/forgot-password",
      "/legal/privacy-policy",
      "/privacy",
      "/terms",
      "/help",
      "/install",
      "/offline",
      "/delete-account",
      "/api/health/live",
      "/manifest.webmanifest",
      "/sw.js",
    ]) {
      const res = await request.get(path, { headers: clientHeaders() });
      expect(res.status(), path).toBe(200);
      expect(new URL(res.url()).pathname, path).not.toBe("/not-open");
    }
  });

  test("[P5-14] W3: the closed page never leads off the site (and is axe clean)", async ({
    page,
  }) => {
    // The guard scans the page a test ends on.
    await page.goto(`/not-open?returnTo=${encodeURIComponent("https://evil.example/")}`);
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in?returnTo=%2Fwallet",
    );
  });

  test("[P5-14] W3: a scan leads to the closed page, sign-in and back; signed in, everything opens", async ({
    page,
    request,
    signInAs,
  }) => {
    const s = await seed(request);
    await page.goto(`/s/${s.shopCode}?src=qr`);
    await expect(page).toHaveURL(/\/not-open\?returnTo=/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Moz Rewards is open by invitation for now",
    );
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await page.getByRole("link", { name: "Sign in" }).click();
    await expect(page).toHaveURL(
      `/sign-in?returnTo=${encodeURIComponent(`/s/${s.shopCode}?src=qr`)}`,
    );
    await expect(page.getByTestId("invitation-only")).toContainText("open by invitation for now");
    await expect(page.getByText(s.shopName)).toHaveCount(0);

    await signInAs("customer");
    await page.goto(`/s/${s.shopCode}`);
    await expect(page.getByTestId("landing-name")).toHaveText(s.shopName);
    await expect(page).toHaveTitle(new RegExp(s.shopName));
    const tag = await page.request.get(s.tagPath, { maxRedirects: 0 });
    expect(tag.headers().location).toBe(`/s/${s.shopCode}?src=nfc`);
    const [offer, listing] = s.known;
    expect(await (await page.request.get(offer?.[0] ?? "")).text()).toContain(s.offerTitle);
    expect(await (await page.request.get(listing?.[0] ?? "")).text()).toContain(s.listingTitle);
    for (const path of ["/offers", "/market", "/join", "/wallet"]) {
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
    }
  });
});

test("[P5-14] W3: with the lock off a visitor reads the same addresses as before", async ({
  request,
}) => {
  const s = await seed(request);
  const [offer, listing, seller] = s.known.map(([real]) => real);
  const signIn = `/sign-in?returnTo=${encodeURIComponent(`/s/${s.shopCode}`)}`;
  for (const [path, words] of [
    [offer, s.offerTitle],
    [listing, s.listingTitle],
    [seller, s.listingTitle],
    [`/s/${s.shopCode}`, s.shopName],
    [signIn, s.shopName],
    ["/offers", ""],
    ["/market", ""],
    ["/join", ""],
  ] as const) {
    const res = await visit(request, path ?? "");
    expect(res.status(), path).toBe(200);
    const text = await res.text();
    expect(text, path).toContain(words);
    expect(text, path).not.toContain("not-open?");
  }
  expect((await visit(request, s.tagPath)).headers().location).toBe(`/s/${s.shopCode}?src=nfc`);
  for (const gone of ["/s/ZZZZZZ", "/not-open"]) {
    expect((await visit(request, gone)).status(), gone).toBe(404);
  }
});
