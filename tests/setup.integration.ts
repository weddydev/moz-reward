import { inject } from "vitest";
import { setDbProcess } from "@/server/db/client";
import { truncateAll, workerDbUrl, workerRoleUrl } from "./support/db";
import { ensureBucket } from "./support/storage";

// Runs before every integration test file, inside its worker. App code connects as the RLS roles (P0-20);
// fixtures and checks use the owner URL (testOwnerDb, DATABASE_URL_MIGRATIONS).
const poolId = process.env.VITEST_POOL_ID ?? "1";
const url = workerDbUrl(poolId);
process.env.DATABASE_URL = workerRoleUrl(poolId, "moz_app");
process.env.DATABASE_URL_AUTH = workerRoleUrl(poolId, "moz_auth");
process.env.DATABASE_URL_WORKER = workerRoleUrl(poolId, "moz_worker");
process.env.DATABASE_URL_MIGRATIONS = url;
// Per run as well as per worker: a process left over from an earlier run can't take this run's jobs.
process.env.REDIS_KEY_PREFIX = `test:${inject("redisRunId")}:w${poolId}:`;
// KI-359: object storage per worker too (the DBs are, the buckets were shared): the demo seed writes fixed shop ids'
// files, so one worker's seed landed in another's reset between its delete and its "prefix is empty" check.
for (const name of ["S3_BUCKET", "S3_PRIVATE_BUCKET"] as const) {
  const base = process.env[name];
  if (!base || base.endsWith(`-w${poolId}`)) continue;
  // The bucket MinIO's init configures (C-127 lifecycle): storage.test.ts checks the infra on it.
  process.env[`${name}_INFRA`] = base;
  process.env[name] = `${base}-w${poolId}`;
}
await ensureBucket();
// Web and worker code share this process: all three role pools (each still its own RLS role).
setDbProcess("test");
await truncateAll(url);
