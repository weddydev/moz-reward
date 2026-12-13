import "./scripts/load-env";
import { defineConfig, devices } from "@playwright/test";
import { chromiumLanguageUse, E2E_PORT, e2eServerEnv } from "./tests/e2e/support/server-env";

/** E2E_BASE_URL points the suite at a deployed environment (staging smoke); otherwise a local test server. */
const isRemote = Boolean(process.env.E2E_BASE_URL);
/**
 * Local server mode (P0-14). Default `prod`: `next start` on the build `pnpm e2e` made in `.next-e2e` — the
 * evidence run. `dev` (`pnpm e2e:dev`): `next dev`, inner loop only. A running server is reused only in dev
 * mode, so a stray `next dev` on :3100 can never pass for a production run (the port clash fails loudly).
 */
const devServer = process.env.E2E_MODE === "dev";
const serverCommand = devServer
  ? `pnpm exec next dev --port ${E2E_PORT}`
  : `pnpm exec next start --port ${E2E_PORT}`;
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${E2E_PORT}`;

// Locally, the Playwright process shares the server's env so spec-level factories hit the same database.
if (!isRemote) Object.assign(process.env, e2eServerEnv());
// Chromium's UI language, hence its date and time inputs, in UK English: given to the Chromium projects only, in
// their own launch env (KI-361; for every browser it slowed Linux WebKit). The container sets it for its browsers.
const chromiumLanguage = chromiumLanguageUse({
  remote: Boolean(process.env.PW_WS_ENDPOINT),
  env: process.env,
});

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "test-results",
  globalSetup: "./tests/e2e/support/warm-up.ts",
  fullyParallel: true,
  // Visual snapshots (@visual) compare against per-OS baselines, so they run only when asked for
  // (VISUAL=1: `pnpm gate:phase`, or `pnpm e2e:visual`), never in an ordinary run or in CI.
  // Perf-budget specs (@perf: CPU-throttled fps / long-task budgets) run only on their own, one worker
  // (PERF=1 … --grep @perf --workers 1: gate:task, gate:phase, CI, nightly), so parallel load can't decide
  // them (process audit 21 Nov: 55.6 fps under a 5-project run, 60 fps alone). Frame-rate budgets (@fps: fps
  // and p95 frame time) also need FPS=1: they measure the machine as much as the code, so they run on CI's fixed
  // runners nightly and in gate:phase, never in a push or task gate (DECISIONS 22 Nov).
  ...(() => {
    const skip = [
      ...(process.env.VISUAL ? [] : ["@visual"]),
      ...(process.env.PERF ? [] : ["@perf"]),
      ...(process.env.FPS ? [] : ["@fps"]),
    ];
    return skip.length ? { grepInvert: new RegExp(skip.join("|")) } : {};
  })(),
  // Per-OS visual baselines are named by the OS the *browser* runs on: under `pnpm e2e:linux` the runner stays on
  // this machine while the browsers render in the Linux container, so `{platform}` would file Linux pixels as
  // this host's baseline (found at the P1-B close: the Linux update overwrote the darwin files).
  snapshotPathTemplate: `{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}-${
    process.env.PW_WS_ENDPOINT ? "linux" : process.platform
  }{ext}`,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  // CI also writes a JSON report (`PW_JSON_OUT`): `pnpm e2e:confirm-flakes` re-runs each flaky test alone before a
  // run may go green (process fix 2, human 23 Nov 2026).
  reporter: process.env.CI
    ? [
        ["github"],
        ["html", { open: "never" }],
        ["json", { outputFile: process.env.PW_JSON_OUT ?? ".artifacts/e2e/results.json" }],
      ]
    : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    // UK copy rules (CLAUDE.md §5) in the evidence too: native date and time inputs show `05/12/2026` and `18:00`,
    // not the US `12/05/2026` and `06:00 PM` (P2-A/P2-B close design reviews). Every project; device descriptors
    // don't set either.
    // Chromium draws those inputs in its UI language, not `locale`: `chromiumLanguage` above (KI-361).
    locale: "en-GB",
    timezoneId: "Europe/London",
    // P1-14: the member-card service worker stays out of every spec but its own (member-card.spec.ts opts in),
    // so no other spec runs through it (design check, plan item 8).
    serviceWorkers: "block",
    // `pnpm e2e:linux`: the browsers run in the Linux Playwright image (scripts/e2e-linux.ts), the runner and the
    // production server stay on this machine.
    ...(process.env.PW_WS_ENDPOINT
      ? { connectOptions: { wsEndpoint: process.env.PW_WS_ENDPOINT } }
      : {}),
    ...(process.env.STAGING_BASIC_AUTH_USER
      ? {
          httpCredentials: {
            username: process.env.STAGING_BASIC_AUTH_USER,
            password: process.env.STAGING_BASIC_AUTH_PASSWORD ?? "",
          },
        }
      : {}),
  },
  // TESTING §1: chromium + webkit (iOS Safari proxy) desktop, two phones, and a 1440 desktop.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], ...chromiumLanguage } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "pixel7", use: { ...devices["Pixel 7"], ...chromiumLanguage } },
    { name: "iphone14", use: { ...devices["iPhone 14"] } },
    {
      name: "desktop1440",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        ...chromiumLanguage,
      },
    },
    // Lighthouse CI (DESIGN §12): only with LIGHTHOUSE=1 (`pnpm test:lighthouse`, `pnpm gate:phase`), so an
    // ordinary `pnpm e2e` or CI run never picks it up. Serial within the file: one audit at a time.
    ...(process.env.LIGHTHOUSE
      ? [{ name: "lighthouse", testDir: "./tests/perf", fullyParallel: false }]
      : []),
    // Molten parity (PD-01, tests/parity): only with PARITY=1 (`pnpm test:parity`, gate:task for PD tasks, CI).
    // Page against reference in the same browser and OS, at device scale 2; viewports are set per test.
    ...(process.env.PARITY
      ? [
          {
            name: "parity-chromium",
            testDir: "./tests/parity",
            timeout: 90_000, // dozens of DSF-2 captures per test (WebKit ~15 s alone)
            use: { ...devices["Desktop Chrome"], deviceScaleFactor: 2, ...chromiumLanguage },
          },
          {
            name: "parity-webkit",
            testDir: "./tests/parity",
            timeout: 90_000, // dozens of DSF-2 captures per test (WebKit ~15 s alone)
            use: { ...devices["Desktop Safari"], deviceScaleFactor: 2 },
          },
        ]
      : []),
  ],
  // Remote targets (staging) are already running: no local web server at all.
  ...(isRemote
    ? {}
    : {
        webServer: {
          command: `pnpm exec tsx tests/e2e/support/prepare-server.ts && ${serverCommand}`,
          url: baseURL,
          reuseExistingServer: devServer && !process.env.CI,
          timeout: 180_000,
          env: e2eServerEnv(),
          stdout: "ignore" as const,
          stderr: "pipe" as const,
        },
      }),
});
