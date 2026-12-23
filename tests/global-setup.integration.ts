import "../scripts/load-env";
import { assertDatabaseReachable, lockTestDatabases, prepareWorkerDatabases } from "./support/db";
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
 * The run holds the databases until the last project's teardown; a second run on this machine fails at once (KI-275).
 */
const run = globalThis as {
  __mozIntegrationSetup?: Promise<string>;
  __mozIntegrationLock?: { projects: number; release?: () => Promise<void> };
};

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const lock = (run.__mozIntegrationLock ??= { projects: 0 });
  lock.projects += 1;
  run.__mozIntegrationSetup ??= (async () => {
    await assertDatabaseReachable();
    lock.release = await lockTestDatabases();
    try {
      await prepareWorkerDatabases();
      await ensureBucket();
    } catch (err) {
      await lock.release();
      throw err;
    }
    return Date.now().toString(36);
  })();
  project.provide("redisRunId", await run.__mozIntegrationSetup);
  return async () => {
    lock.projects -= 1;
    if (lock.projects === 0) await lock.release?.();
  };
}
