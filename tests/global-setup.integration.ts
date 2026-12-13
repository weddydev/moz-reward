import "../scripts/load-env";
import { assertDatabaseReachable, prepareWorkerDatabases } from "./support/db";
import { ensureBucket } from "./support/storage";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** Unique per run: Redis keys and BullMQ queues of one run never meet another run's leftovers. */
    redisRunId: string;
  }
}

/**
 * Once per run, shared by the `integration` and `integration-exclusive` projects (each project calls its global
 * setup; the second reuses the first's databases and run id instead of rebuilding them). Needs `pnpm services:up`.
 */
const run = globalThis as { __mozIntegrationSetup?: Promise<string> };

export default async function setup(project: TestProject): Promise<void> {
  run.__mozIntegrationSetup ??= (async () => {
    await assertDatabaseReachable();
    await prepareWorkerDatabases();
    await ensureBucket();
    return Date.now().toString(36);
  })();
  project.provide("redisRunId", await run.__mozIntegrationSetup);
}
