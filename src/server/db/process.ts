import "server-only";

/**
 * Which process this is (P0-20): `web` (Next.js), `worker` (jobs, CLI scripts), `synthetic` (the synthetic checks'
 * CLI: auth + system, KI-272) or `test` (integration tests run web and worker code in one process). `setDbProcess`
 * in ./client sets it before the first query; unset means web. Kept apart from ./client so the authz layer can read
 * it without loading the driver and schema.
 */
export type DbProcess = "web" | "worker" | "synthetic" | "test";

const globalForDb = globalThis as unknown as { __mozDbProcess?: DbProcess };

export const dbProcess = (): DbProcess => globalForDb.__mozDbProcess ?? "web";
