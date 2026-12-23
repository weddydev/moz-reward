import { defineConfig } from "vitest/config";

/**
 * TEMPORARY (T-34, removed after P6-01). The people of the shop move's rehearsal (`rehearse.sh` starts it with one
 * environment's addresses and keys). Reads no .env file: everything comes from the caller.
 */
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: { "server-only": new URL("../../stubs/empty.ts", import.meta.url).pathname },
  },
  test: {
    name: "rehearsal",
    environment: "node",
    include: ["tests/rehearsal/shop-move/*.steps.ts"],
    testTimeout: 180_000,
    maxWorkers: 1,
  },
});
