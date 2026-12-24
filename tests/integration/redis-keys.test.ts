import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "@/server/env";
import { limiterRedis } from "@/server/security/rate-limit";
import { removeRunKeys, scanKeys } from "../support/redis-keys";

const run = `probe${Date.now().toString(36)}`;
afterAll(async () => {
  for (const id of [run, `${run}b`]) await removeRunKeys(env().REDIS_URL, id);
});

describe("[P5-14] the tests' own Redis lookups (KI-248)", () => {
  it("[P5-14] finds every key of a prefix once, over many pages; removing a run leaves the others", async () => {
    const mine = Array.from({ length: 2_500 }, (_, i) => `test:${run}:w1:k${i}`);
    const other = `test:${run}b:w1:k`;
    const redis = limiterRedis();
    await redis.mset(...[...mine, other].flatMap((k) => [k, "1"]));
    expect((await scanKeys(env().REDIS_URL, `test:${run}:w1:*`)).sort()).toEqual(mine.sort());
    await removeRunKeys(env().REDIS_URL, run);
    expect(await scanKeys(env().REDIS_URL, `test:${run}*`)).toEqual([other]);
    await expect(removeRunKeys(env().REDIS_URL, "*")).rejects.toThrow("not a test run id");
  });

  it("[P5-14] no integration or authz test calls KEYS, which holds Redis for every other worker", () => {
    const files = execFileSync("git", [
      "ls-files",
      "tests/integration",
      "tests/authz",
      "tests/support",
    ])
      .toString()
      .split("\n")
      .filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((f) => /\.keys\(\s*[`"']/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
