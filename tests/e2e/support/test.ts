/**
 * Shared Playwright fixtures (TESTING §6, §8). Every spec imports `test`/`expect` from here, never
 * from @playwright/test directly, so the console/network guard is always on.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type TestInfo,
} from "@playwright/test";
import type { ActorRole } from "@/server/testing/factories";
import { readsRetryOnReset } from "./route-fetch";
import { CONSENT_COOKIE, CONSENT_VERSION } from "../../../src/lib/consent";
import { TEST_API_HEADER, testApiToken } from "../../../src/lib/test-api-token";
import { countEmailsTo, firstLink, latestEmailTo } from "../../support/mailpit";

export { expect };

/** Header every `/api/test/*` call needs (SEC-L4); the Playwright process shares the server's AUTH_SECRET. */
export function testApiHeaders(): Record<string, string> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set: run pnpm setup:env");
  return { [TEST_API_HEADER]: testApiToken(secret) };
}

export type GuardProblem = {
  kind: "pageerror" | "console" | "requestfailed" | "http5xx" | "axe";
  text: string;
  /** When and on which page it came, plus what preceded a bare WebKit "Load failed" (KI-52); shown, never matched. */
  where?: string;
  /** The page was left right after it: a fetch the navigation cut off (KI-52, WebKit). */
  leftBehind?: boolean;
};

/** The accessibility bar every page meets (DESIGN/ENGINEERING §1): WCAG 2.2 AA, serious + critical. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

/**
 * axe scan of the page a test ends on (P0-14 guard). Skipped for pages outside the app (about:blank in
 * API-only tests, external sites) and for tests that already failed (their own error is the one to read).
 */
export async function axeProblems(
  page: Page,
  baseURL: string | undefined,
): Promise<GuardProblem[]> {
  if (page.isClosed() || !baseURL) return [];
  const url = page.url();
  if (!url.startsWith(new URL(baseURL).origin)) return [];
  // Dynamic pages stream metadata after the visible content (Next "streaming metadata"), so right after a
  // client navigation <title> can still be empty. Wait for it (2 s cap); a page that never gets one still fails.
  const titled = () =>
    page
      .waitForFunction(() => document.title !== "", undefined, { timeout: 2000 })
      .catch(() => undefined);
  await titled();
  // Hydration enables controls (disabled until hydrated) and they fade in: wait for it first, else the scan can
  // land mid-fade on a slow runner (CI 42772627338). <html data-hydrated> is set by ApplyPreferences (2 s cap).
  await page
    .waitForFunction(
      // The root marks <html> from its own Suspense boundary, which can hydrate before the page segment; a
      // page whose controls wait for hydration marks itself `data-hydrating` until then (CI 43005714982:
      // axe saw /dev/ui's scroll rows with every control still disabled).
      () =>
        document.documentElement.dataset.hydrated === "true" &&
        !document.querySelector("[data-hydrating]"),
      undefined,
      { timeout: 2000 },
    )
    .catch(() => undefined);
  // Measure the settled page: a scan during a transition (e.g. a button fading from its pre-hydration
  // disabled opacity to 1) reads blended colours and reports false contrast failures. Finite animations only
  // (spinners loop forever). Checked from animation frames, not from `finished` promises raced with a timer:
  // WebKit advances an animation's computed style only when it renders a frame, and Linux WebKit can go
  // without one for over a second while idle, so the timer ended the wait with items still at their start
  // opacity (CI 43181605309, stagger list). Capped at 8 s (a hidden page gets no frames): above Linux WebKit's
  // longest no-frame window after a load (6.2 s, KI-10); 3 s let axe read a shop page mid-fade (iphone14, CI
  // 45647684620).
  await page
    .evaluate(
      () =>
        new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(cap);
            resolve();
          };
          const cap = setTimeout(done, 8000);
          const check = (): void => {
            const busy = document
              .getAnimations()
              .some(
                (a) =>
                  a.effect?.getComputedTiming().iterations !== Infinity &&
                  (a.playState === "running" || a.pending),
              );
            if (busy) requestAnimationFrame(check);
            else done();
          };
          requestAnimationFrame(check);
        }),
    )
    .catch(() => undefined);
  // Toasts are left out: each runs on its own 3.6 s timer, so one can start its 260 ms fall-and-fade while
  // the scan is running, after the wait above, and axe then reads its fading text as low contrast (full CI
  // 45037229830, loyalty-settings on Pixel 7). A fully shown toast is axe-checked in overlays.spec
  // "[P0-09] toast open: axe clean".
  // Back drops the title until the earlier address's metadata is fetched again (about 0.1 s), which can begin after the
  // wait at the top of this function: looked at once more, just before the scan (KI-298).
  await titled();
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).exclude(".m-toast").analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({
      kind: "axe" as const,
      text: `${v.id} on ${new URL(url).pathname}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    }));
}

type Options = {
  /** Problems this test expects (e.g. a deliberate 500). Matched against `kind: text`. */
  guardAllow: RegExp[];
  /** P0-13: the analytics choice already stored when the page opens (null = undecided: the notice shows). */
  analyticsConsent: "granted" | "denied" | null;
  /**
   * P1-10: open the realtime stream (`/api/sse/*`). Off by default: the fixture sends `x-moz-e2e-realtime: off` and the route answers 403 (the client then
   * stops for good: no retries, no polling), because an open stream never lets `networkidle` settle and would
   * refresh pages under other specs. Realtime specs opt in with `test.use({ realtime: true })`.
   */
  realtime: boolean;
};

type SignedIn = {
  userId: string;
  email: string;
  shopId: string | null;
  shopCode: string | null;
  role: ActorRole;
  /** Shops the actor was also made staff of (`extraShops`). */
  extraShopIds: string[];
  /** With `totp: true`: the enrolled authenticator secret (base32). */
  totpSecret?: string;
  /** With `totp: true`: what they sign in with through the form (P5-14). */
  password?: string;
  /** A customer's member ID (P2-13). */
  memberId?: string | null;
};
type CreatedUser = { userId: string; email: string; password: string; totpSecret?: string };

/**
 * Opens an emailed sign-in link the way a person does (P0-19): the link shows the confirm page, and the token
 * is used only when "Sign in" is pressed.
 */
export async function openSignInLink(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Finish signing in" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Unique, undeliverable address (`.invalid` TLD); Mailpit still captures it. Specs never import server code. */
export const uniqueEmail = (label: string): string =>
  `${label}.${randomUUID().slice(0, 12)}@test.moz.invalid`;

/**
 * A fresh client address (IPv6 documentation range, random /64: limits key IPv6 by its /64). The E2E server trusts X-Forwarded-For the way it does
 * behind Caddy (TRUSTED_PROXY=caddy, P0-19), so per-IP limits run exactly as on staging. Every test gets its
 * own (the `clientIp` fixture); contexts a spec opens itself pass `{ extraHTTPHeaders: clientHeaders() }`.
 */
export const newClientIp = (): string =>
  `2001:db8:${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}::e2e`;
export const clientHeaders = (ip: string = newClientIp()): Record<string, string> => ({
  "x-forwarded-for": ip,
});

/**
 * The analytics consent cookie's value for the notice's current wording (`analytics-v<CONSENT_VERSION>-<choice>`,
 * P0-13; v2 since P5-05). Specs and the parity harness store it through this, so a wording bump moves them all.
 */
export const consentCookieValue = (choice: "granted" | "denied"): string =>
  `analytics-v${String(CONSENT_VERSION)}-${choice}`;

/** P0-13: a stored analytics choice, so the cookie notice doesn't sit over a spec's controls. */
export async function storeConsent(
  context: BrowserContext,
  baseURL: string,
  choice: "granted" | "denied" = "denied",
): Promise<void> {
  await context.addCookies([
    { name: CONSENT_COOKIE, value: consentCookieValue(choice), url: baseURL, sameSite: "Lax" },
  ]);
}

/**
 * A second browser for a spec (another device, a signed-out visitor): its own client address and the same
 * stored consent choice as the `page` fixture. Without it the cookie notice covers controls at 390×664
 * (iPhone 14 on Windows WebKit: the sign-in button sits 23px above the notice on macOS).
 */
export async function newClientContext(
  browser: Browser,
  baseURL: string,
  options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    extraHTTPHeaders: clientHeaders(),
    ...options,
    baseURL,
  });
  await storeConsent(context, baseURL);
  return context;
}

type Fixtures = {
  /** This test's client address, sent as X-Forwarded-For on every page and API request. */
  clientIp: string;
  guard: { problems: GuardProblem[] };
  signInAs: (
    role: ActorRole,
    opts?: {
      shopId?: string;
      extraShops?: number;
      profile?: boolean;
      perAwardLimit?: number;
      totp?: boolean;
      /** An admin whose membership is this many days old (P2-13: recovery approvals need ≥ 7). */
      adminAgeDays?: number;
    },
  ) => Promise<SignedIn>;
  /** A password user with no session, via `/api/test/user` (for flows that sign in through the UI). */
  createUser: (
    label?: string,
    opts?: { totp?: boolean; failedSignIns?: number; admin?: boolean },
  ) => Promise<CreatedUser>;
  /** Freezes the page clock at an ISO instant (Europe/London is the app's zone; pass an explicit offset). */
  freezeTime: (iso: string) => Promise<void>;
  /** Screenshot to `.artifacts/screens/<task-id>/<name>--<project>.png`; returns the path to inspect. */
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>;
  mail: {
    latestTo: typeof latestEmailTo;
    countTo: typeof countEmailsTo;
    firstLink: typeof firstLink;
  };
  pushes: () => Promise<
    Array<{
      subscription: { endpoint: string };
      payload: { title: string; body: string; url?: string };
    }>
  >;
};

/**
 * How long `shoot` waits for the page to answer a viewport change before shooting anyway (KI-318): the first resize
 * after a load waited 5.4–7.6 s for a rendering update on Linux WebKit (container probe, iphone14), later ones
 * ~0.7 s; Chromium answers within a frame. The end-state limit, as other frame-driven waits (KI-10).
 */
const RESIZE_SETTLE_MS = 15_000;

/**
 * After a live `setViewportSize`, Linux WebKit paints a screenshot from the new layout before the next rendering
 * update runs the page's ResizeObservers (KI-10), so the dock's gold and anything else placed from an observer
 * still sits where the old width put it (P2-C close D1, KI-318). A ResizeObserver made now is delivered in the
 * same broadcast as the page's own, after them; one frame later React has committed what they set. Capped: a shot
 * is evidence to inspect, not a test step, so a starved browser only delays it. The time waited is added to the
 * test's own budget, so the wait never turns a journey with a few shots into a timeout.
 */
async function resizeObserved(page: Page): Promise<void> {
  await page.evaluate(
    (cap) =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, cap);
        const ro = new ResizeObserver(() => {
          ro.disconnect();
          requestAnimationFrame(() => {
            clearTimeout(timer);
            done();
          });
        });
        ro.observe(document.documentElement);
      }),
    RESIZE_SETTLE_MS,
  );
}

/** Browsers refuse a screenshot over 32,767 px on either side (WebKit, Chromium); see `shoot`. */
const SCREENSHOT_MAX_PX = 32_767;
/** Segment height (CSS px) when a page is taller than the limit even at CSS scale. */
const SCREENSHOT_SEGMENT_PX = 16_000;
/** The IDs a title may carry (`scripts/check-test-titles.ts`): the screenshots' folder. */
const TASK_ID = /\[(P\d-\d{2}[a-z]?|(?:PD|PX|DR|DI|S)-\d{2}|IC-\d|J\d{1,2})\]/;

export function taskIdFrom(info: Pick<TestInfo, "titlePath">): string {
  for (const part of [...info.titlePath].reverse()) {
    const m = TASK_ID.exec(part);
    if (m?.[1]) return m[1];
  }
  return "untagged";
}

const HYDRATION = /hydrat/i;
/** The browser's own echo of a failed resource load; the network listeners below record it precisely (with URL). */
const RESOURCE_ECHO = /^Failed to load resource: the server responded with a status of \d{3}/;

/** Wires listeners that collect every uncaught error, console.error, hydration warning and failed request. */
/**
 * WebKit only: a page load (`goto`, a full navigation) cancels the nav links' prefetches still in flight, and
 * WebKit reports each cancelled fetch as an uncaught "…?_rsc=… due to access control checks" error. Nothing
 * failed for the user, and every portal page has a nav full of prefetched links (P0-12), so the guard ignores
 * exactly this message on WebKit. (Browser Sentry drops it too: PROGRESS follow-up.) The same report comes for
 * the realtime streams (`/api/sse/me`, and `/api/sse/shop/<id>` on every dashboard page since the shop layout
 * holds it) cut off by a load, although `connect()` catches it (src/lib/realtime/client.ts; CI spec-repeat
 * 45660308963, P1-19; CI 45790719090, P1-C close), and the member card's token fetch (`/api/me/member-qr`, on Me and
 * every shop page; `fetchCard` catches it; P1-14), and the kit page's file poll (`prepareKitAction`, a Server Action
 * POST to `/dashboard/kit` on mount, caught in KitBoard; CI 47733386354 iphone14, P3-D close).
 */
const WEBKIT_CANCELLED_PREFETCH =
  /^pageerror: .*(?:[?&]_rsc=\S*|\/api\/sse\/(?:me|shop\/[0-9a-f-]{36})|\/api\/me\/(?:member-qr|celebration)|\/dashboard\/kit) due to access control checks\.$/;

/**
 * WebKit only (KI-52): a `goto` also cancels a module the page fetches on its own after it is up (`loadWithOneRetry`),
 * which the app then reports as a first failed attempt. Harmless only when the page was left right after it: the same
 * message on a page that stays (a chunk that is really gone) still fails the test, and so does a second attempt.
 */
const LATE_MODULE_CUT_OFF = /^[\w-]+ failed to load \(attempt 1\)$/;

/** How far back the page's navigations and cancelled loads are listed under a bare "Load failed" (KI-52). */
const LOAD_FAILED_LOOKBACK_MS = 3000;
const LOAD_FAILED = /^(?:TypeError: )?Load failed$/;

function watch(page: Page, problems: GuardProblem[]): void {
  const t0 = Date.now();
  const secs = (t: number): string => `${((t - t0) / 1000).toFixed(1)} s`;
  const path = (url: string): string => url.replace(/^https?:\/\/[^/]+/, "").slice(0, 120);
  // KI-52: WebKit reports a fetch a page load cancelled as a bare "Load failed" (no URL, no stack). The navigations
  // and the loads that failed or were cancelled just before it name the culprit in the guard's message.
  const recent: { t: number; line: string }[] = [];
  const note = (line: string): void => {
    recent.push({ t: Date.now(), line });
    if (recent.length > 40) recent.shift();
  };
  const where = (text: string): string => {
    const now = Date.now();
    const at = `at ${secs(now)} on ${path(page.url())}`;
    if (!LOAD_FAILED.test(text)) return at;
    const before = recent.filter((r) => now - r.t <= LOAD_FAILED_LOOKBACK_MS);
    return [at, ...before.map((r) => `${secs(r.t)} ${r.line}`)].join("\n      ");
  };
  const cutOff: { t: number; problem: GuardProblem }[] = [];
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    note(`navigated to ${path(frame.url())}`);
    for (const { t, problem } of cutOff.splice(0))
      if (Date.now() - t <= LOAD_FAILED_LOOKBACK_MS) problem.leftBehind = true;
  });
  page.on("pageerror", (err) => {
    const problem: GuardProblem = {
      kind: "pageerror",
      text: err.message,
      where: where(err.message),
    };
    problems.push(problem);
    if (LATE_MODULE_CUT_OFF.test(err.message)) cutOff.push({ t: Date.now(), problem });
  });
  page.on("console", (msg) => {
    const text = msg.text();
    if (RESOURCE_ECHO.test(text)) return;
    if (msg.type() === "error" || (msg.type() === "warning" && HYDRATION.test(text)))
      problems.push({ kind: "console", text, where: where(text) });
  });
  page.on("requestfailed", (req) => {
    const reason = req.failure()?.errorText ?? "failed";
    note(`${req.resourceType()} ${req.method()} ${path(req.url())} failed: ${reason}`);
    // Navigations/aborts the browser cancels on purpose are not failures.
    if (/ERR_ABORTED|cancelled|NS_BINDING_ABORTED/i.test(reason)) return;
    problems.push({ kind: "requestfailed", text: `${req.method()} ${req.url()} ${reason}` });
  });
  page.on("response", (res) => {
    if (res.status() >= 500)
      problems.push({
        kind: "http5xx",
        text: `${res.status()} ${res.request().method()} ${res.url()}`,
      });
  });
}

export const test = base.extend<Fixtures & Options>({
  guardAllow: [[], { option: true }],

  clientIp: async ({}, provide) => {
    await provide(newClientIp());
  },
  // P1-10: realtime off unless the spec opts in, by a header the SSE route honours only when APP_ENV=test. Not
  // `page.route` (WebKit then intercepts every request with the HTTP cache off: CI 45596050268) and not a cookie
  // (specs clear cookies between roles: CI 45619492506). KNOWN_ISSUES KI-60.
  extraHTTPHeaders: async ({ extraHTTPHeaders, clientIp, realtime }, provide) => {
    await provide({
      ...extraHTTPHeaders,
      ...clientHeaders(clientIp),
      ...(realtime ? {} : { "x-moz-e2e-realtime": "off" }),
    });
  },

  analyticsConsent: ["denied", { option: true }],
  realtime: [false, { option: true }],

  // KI-112: a test's own GETs survive an idle keep-alive socket the server has just closed (`page.request` is
  // `context.request`).
  context: async ({ context }, provide) => {
    readsRetryOnReset(context.request);
    await provide(context);
  },
  request: async ({ request }, provide) => {
    readsRetryOnReset(request);
    await provide(request);
  },

  // Unhandled promise rejections don't always surface as `pageerror` (WebKit); re-raise them as errors.
  page: async ({ page, analyticsConsent, baseURL }, provide) => {
    // The consent spec sets `analyticsConsent: null` to start undecided.
    if (analyticsConsent && baseURL) {
      await storeConsent(page.context(), baseURL, analyticsConsent);
    }
    await page.addInitScript(() => {
      window.addEventListener("unhandledrejection", (e) => {
        const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
        console.error(`Unhandled rejection: ${reason}`);
      });
    });
    await provide(page);
  },

  guard: [
    async ({ page, guardAllow, baseURL, browserName }, provide, testInfo) => {
      const problems: GuardProblem[] = [];
      watch(page, problems);
      await provide({ problems });
      // Only when the body itself passed (not `=== expectedStatus`: a `test.fail()` self-test expects
      // "failed", and its axe check is exactly what must run).
      if (testInfo.status === "passed") problems.push(...(await axeProblems(page, baseURL)));
      const allowed =
        browserName === "webkit" ? [...guardAllow, WEBKIT_CANCELLED_PREFETCH] : guardAllow;
      const unexpected = problems.filter(
        (p) =>
          !(browserName === "webkit" && p.leftBehind) &&
          !allowed.some((re) => re.test(`${p.kind}: ${p.text}`)),
      );
      if (unexpected.length > 0) {
        await testInfo.attach("console-network-guard", {
          body: JSON.stringify(unexpected, null, 2),
          contentType: "application/json",
        });
        throw new Error(
          `Console/network guard: ${unexpected.length} problem(s)\n${unexpected.map((p) => `  - ${p.kind}: ${p.text}${p.where ? `\n      (${p.where})` : ""}`).join("\n")}`,
        );
      }
    },
    { auto: true },
  ],

  signInAs: async ({ page }, provide) => {
    await provide(async (role, opts = {}) => {
      // page.request shares the browser context's cookie jar, so the session cookie applies to `page`.
      const res = await page.request.post("/api/test/session", {
        data: { role, ...opts },
        headers: testApiHeaders(),
      });
      expect(res.status(), `test session for ${role}`).toBe(200);
      return (await res.json()) as SignedIn;
    });
  },

  createUser: async ({ request }, provide) => {
    await provide(async (label = "e2e-user", opts = {}) => {
      const res = await request.post("/api/test/user", {
        data: { label, ...opts },
        headers: testApiHeaders(),
      });
      expect(res.status(), "test user").toBe(200);
      return (await res.json()) as CreatedUser;
    });
  },

  freezeTime: async ({ page }, provide) => {
    await provide(async (iso) => {
      await page.clock.setFixedTime(new Date(iso));
    });
  },

  shoot: async ({ page }, provide, testInfo) => {
    // The viewport the page's ResizeObservers have answered: the project's at the start.
    const sizeOf = (): string => JSON.stringify(page.viewportSize());
    let settled = sizeOf();
    await provide(async (name, opts = {}) => {
      const now = sizeOf();
      if (now !== settled) {
        const t0 = Date.now();
        await resizeObserved(page);
        if (testInfo.timeout > 0) testInfo.setTimeout(testInfo.timeout + (Date.now() - t0));
        settled = now;
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const dir = path.join(".artifacts", "screens", taskIdFrom(testInfo));
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}--${testInfo.project.name}.png`);
      const fullPage = opts.fullPage ?? true;
      // WebKit on Windows refuses shots over 32767 device px ("Cannot take screenshot larger than 32767
      // pixels"): /dev/ui is ~22,000 CSS px tall, × DPR 2–3 on phones. Only those shots drop to CSS scale.
      const size = fullPage
        ? await page.evaluate(() => ({
            width: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
            dpr: window.devicePixelRatio,
          }))
        : null;
      const tooTall = size !== null && size.height * size.dpr > SCREENSHOT_MAX_PX;
      // caret "initial": hiding the caret writes inline styles onto inputs, which React reports as a hydration
      // mismatch when the shot is taken before the page segment has hydrated. Screenshots must not touch the DOM.
      const base = {
        fullPage,
        animations: "disabled" as const,
        caret: "initial" as const,
        ...(tooTall ? { scale: "css" as const } : {}),
      };
      // Taller than the limit even at CSS scale (/dev/ui at 320 px, ~33,000 CSS px, KI-43): the page is shot in
      // clipped segments (file, file-part2, …), so every part of it is still captured and inspected.
      if (size !== null && size.height > SCREENSHOT_MAX_PX) {
        for (let y = 0, part = 1; y < size.height; y += SCREENSHOT_SEGMENT_PX, part++) {
          const height = Math.min(SCREENSHOT_SEGMENT_PX, size.height - y);
          await page.screenshot({
            ...base,
            path: part === 1 ? file : file.replace(/\.png$/, `-part${String(part)}.png`),
            clip: { x: 0, y, width: size.width, height },
          });
        }
        return file;
      }
      await page.screenshot({ ...base, path: file });
      return file;
    });
  },

  mail: async ({}, provide) => {
    await provide({ latestTo: latestEmailTo, countTo: countEmailsTo, firstLink });
  },

  pushes: async ({ page }, provide) => {
    await provide(async () => {
      const res = await page.request.get("/api/test/push", { headers: testApiHeaders() });
      expect(res.status()).toBe(200);
      return (await res.json()) as Awaited<ReturnType<Fixtures["pushes"]>>;
    });
  },
});
