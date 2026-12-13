import react from "@vitejs/plugin-react";
import { config } from "dotenv";
import { configDefaults, defineConfig } from "vitest/config";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const shared = {
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
    // `server-only` throws outside the react-server condition; tests import server modules directly.
    alias: { "server-only": new URL("./tests/stubs/empty.ts", import.meta.url).pathname },
  },
};

/** Integration files that must run alone (the `integration-exclusive` project, KI-360). */
const EXCLUSIVE = "tests/integration/**/*.exclusive.test.ts";

/** Every test run is APP_ENV=test (enables the test-only seeding API and Better Auth test utils). */
const testEnv = {
  APP_ENV: "test",
  APP_URL: "http://localhost:3000",
  EMAIL_PROVIDER: "smtp",
  SMTP_HOST: process.env.SMTP_HOST ?? "localhost",
  REDIS_URL: process.env.REDIS_URL_TEST ?? "redis://:moz@localhost:6379/1",
  REDIS_CACHE_URL: process.env.REDIS_CACHE_URL_TEST ?? "redis://:moz@localhost:6380/1",
  // Fixed, obviously fake values: tests must pass on a fresh clone and never use a developer's real secrets.
  AUTH_SECRET: "test-only-auth-secret-not-used-anywhere-else",
  EMAIL_FROM: "Moz Rewards Test <test@test.moz.invalid>",
};

export default defineConfig({
  test: {
    projects: [
      {
        ...shared,
        test: {
          name: "unit",
          // Projects with different maxWorkers must run in separate groups: unit first, then integration.
          sequence: { groupOrder: 0 },
          environment: "node",
          include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "tests/support/**/*.test.ts"],
          setupFiles: ["./tests/setup.ts"],
          restoreMocks: true,
          // Unit tests never touch a database; a placeholder URL keeps env validation honest.
          env: {
            ...testEnv,
            DATABASE_URL: "postgres://unit:unit@127.0.0.1:1/none",
            DATABASE_URL_AUTH: "postgres://unit:unit@127.0.0.1:1/none",
          },
        },
      },
      {
        ...shared,
        test: {
          name: "integration",
          sequence: { groupOrder: 1 },
          environment: "node",
          // `tests/scale` (C-110 timings, minutes of seeding) only with SCALE=1: `pnpm test:scale`.
          include:
            process.env.SCALE === "1"
              ? ["tests/scale/**/*.scale.test.ts"]
              : ["tests/integration/**/*.test.ts", "tests/authz/**/*.test.ts"],
          exclude: [...configDefaults.exclude, EXCLUSIVE],
          globalSetup: ["./tests/global-setup.integration.ts"],
          setupFiles: ["./tests/setup.ts", "./tests/setup.integration.ts"],
          restoreMocks: true,
          maxWorkers: 4, // must match INTEGRATION_WORKERS in tests/support/db.ts
          // Cold imports of Better Auth + DB client take 2–6 s under 4 parallel workers (Windows); unit stays 5 s.
          testTimeout: 15_000,
          env: testEnv,
        },
      },
      {
        ...shared,
        test: {
          // KI-360: files that change a shared service instance-wide (redis-cache's maxmemory) run here, alone and
          // after `integration`, so they can't evict or break another worker's state. Same setup as `integration`.
          name: "integration-exclusive",
          sequence: { groupOrder: 2 },
          environment: "node",
          include: process.env.SCALE === "1" ? [] : [EXCLUSIVE],
          globalSetup: ["./tests/global-setup.integration.ts"],
          setupFiles: ["./tests/setup.ts", "./tests/setup.integration.ts"],
          restoreMocks: true,
          maxWorkers: 1,
          testTimeout: 15_000,
          env: testEnv,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/app/dev/**", "src/features/dev/**"],
      thresholds: {
        "src/server/services/**": { lines: 90, branches: 90 },
        // Loyalty engine (TESTING §2): money-like rules, ≥ 95%.
        "src/lib/loyalty/engine.ts": { lines: 95, branches: 95, functions: 95, statements: 95 },
      },
    },
  },
});
