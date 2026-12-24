import { Redis } from "ioredis";

/**
 * Key lookups for tests (KI-248). `KEYS` walks the whole instance in one go and Redis answers nobody meanwhile, so with
 * the backup drills' containers busy beside it one call held Redis for a second: the test's own next command, and any
 * other worker's, ran into the app clients' tight deadlines ("Command timed out"). `SCAN` lets others in between its
 * steps, and a plain connection of its own has no command deadline.
 */
async function eachPage(
  url: string,
  pattern: string,
  onPage: (keys: string[], redis: Redis) => Promise<void> | void,
): Promise<void> {
  const redis = new Redis(url, { connectionName: "moz:test-scan" });
  try {
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 1_000);
      cursor = next;
      if (keys.length > 0) await onPage(keys, redis);
    } while (cursor !== "0");
  } finally {
    redis.disconnect();
  }
}

/** Every key matching the glob, once each. Start it with this worker's `REDIS_KEY_PREFIX`. */
export async function scanKeys(url: string, pattern: string): Promise<string[]> {
  const found = new Set<string>();
  await eachPage(url, pattern, (keys) => {
    for (const k of keys) found.add(k);
  });
  return [...found];
}

/** Removes one run's keys (every worker's), so a laptop's Redis doesn't grow with each run. Other runs' keys stay. */
export async function removeRunKeys(url: string, runId: string): Promise<void> {
  if (!/^[a-z0-9]+$/.test(runId)) throw new Error("not a test run id");
  await eachPage(url, `test:${runId}:*`, async (keys, redis) => {
    await redis.unlink(...keys);
  });
}
