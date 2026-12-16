import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { LATENCY_BOUNDS_MS, bucketOf } from "@/lib/route-stats";
import { ingestAccessLog, minuteKey, offsetKey, readRouteStats } from "@/server/ops/route-stats";
import { limiterRedis } from "@/server/security/rate-limit";

const HOST = "app.example.test";
/** Now, 20 s into the minute (the bucket keys expire by the real clock, so the test date can't be fixed). */
const NOW = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 20_000);
const nowMinute = Math.floor(NOW.getTime() / 60_000);

const dir = mkdtempSync(join(tmpdir(), "moz-route-stats-"));
let n = 0;
const fresh = (): string => join(dir, `access-${++n}.log`);

function entry(
  uri: string,
  opts: { status?: number; ms?: number; method?: string; host?: string; at?: Date } = {},
): string {
  return `${JSON.stringify({
    level: "info",
    ts: (opts.at ?? NOW).getTime() / 1000,
    logger: "http.log.access.log0",
    msg: "handled request",
    request: { proto: "HTTP/2.0", method: opts.method ?? "GET", host: opts.host ?? HOST, uri },
    bytes_read: 0,
    duration: (opts.ms ?? 20) / 1000,
    size: 10,
    status: opts.status ?? 200,
  })}\n`;
}

const ingest = (file: string, extra: { now?: Date; maxBytes?: number } = {}) =>
  ingestAccessLog({ file, host: HOST, now: NOW, ...extra });

const routeRow = async (route: string) =>
  (await readRouteStats({ now: NOW })).rows.find((r) => r.route === route);

beforeEach(async () => {
  const redis = limiterRedis();
  const keys = [offsetKey()];
  for (let i = -5; i < 200; i++) keys.push(minuteKey(nowMinute - i));
  await redis.del(...keys);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("[P5-12] per-route stats from the Caddy access log (C-305)", () => {
  it("no access log (local, test, before the first request) → nothing read, nothing stored", async () => {
    expect(await ingest(join(dir, "missing.log"))).toEqual({ status: "no-log" });
    expect(await readRouteStats({ now: NOW })).toEqual({ rows: [], lastReadAt: null });
  });

  it("rate, p95 and 5xx rate per route pattern; ids and shop codes never stored", async () => {
    const file = fresh();
    const lines = [
      ...Array.from({ length: 19 }, () => entry("/s/ZX81QK", { ms: 30 })),
      entry("/s/AB12CD", { ms: 900 }),
      entry("/api/health/ready", { status: 503, ms: 5 }),
      entry("/api/health/ready", { status: 200, ms: 5 }),
      entry("/s/ZX81QK", { status: 404 }), // a 4xx is not our error
    ];
    writeFileSync(file, lines.join(""));
    const res = await ingest(file);
    expect(res).toMatchObject({ status: "ok", samples: 23, skipped: 0, rolled: false });

    const view = await readRouteStats({ now: NOW });
    expect(view.lastReadAt?.getTime()).toBe(NOW.getTime());
    expect(view.rows.map((r) => r.route)).toEqual(["GET /s/[code]", "GET /api/health/ready"]);
    expect(await routeRow("GET /s/[code]")).toMatchObject({
      requests: 21,
      errorPct: 0,
      p95Ms: LATENCY_BOUNDS_MS[bucketOf(30)],
    });
    expect(await routeRow("GET /api/health/ready")).toMatchObject({ requests: 2, errorPct: 50 });

    const stored = JSON.stringify(await limiterRedis().hgetall(minuteKey(nowMinute)));
    expect(stored).not.toContain("ZX81QK");
    expect(stored).not.toContain("AB12CD");
  });

  it("the next tick reads only what was appended (no double count)", async () => {
    const file = fresh();
    writeFileSync(file, entry("/offers").repeat(3));
    await ingest(file);
    appendFileSync(file, entry("/offers").repeat(2));
    expect(await ingest(file)).toMatchObject({ samples: 2 });
    expect(await ingest(file)).toMatchObject({ samples: 0, bytes: 0 });
    expect((await routeRow("GET /offers"))?.requests).toBe(5);
  });

  it("a line still being written is left for the next tick", async () => {
    const file = fresh();
    const whole = entry("/offers");
    writeFileSync(file, whole + whole.slice(0, 40));
    expect(await ingest(file)).toMatchObject({ samples: 1 });
    appendFileSync(file, whole.slice(40));
    expect(await ingest(file)).toMatchObject({ samples: 1 });
    expect((await routeRow("GET /offers"))?.requests).toBe(2);
  });

  it("Caddy rolled the log (new file in its place) → reading starts at 0 of the new file", async () => {
    const file = fresh();
    writeFileSync(file, entry("/offers").repeat(4));
    await ingest(file);
    rmSync(file);
    writeFileSync(file, entry("/offers"));
    // Same name, new inode (and smaller): both mean "rolled".
    expect(await ingest(file)).toMatchObject({ rolled: true, samples: 1 });
    expect((await routeRow("GET /offers"))?.requests).toBe(5);
  });

  it("a truncated file (smaller than the offset) also starts again at 0", async () => {
    const file = fresh();
    writeFileSync(file, entry("/offers").repeat(4));
    await ingest(file);
    truncateSync(file, 0);
    appendFileSync(file, entry("/offers"));
    expect(await ingest(file)).toMatchObject({ rolled: true, samples: 1 });
  });

  it("a backlog larger than one read is caught up over several ticks", async () => {
    const file = fresh();
    const line = entry("/offers");
    // First run reads only the tail; set an offset of 0 by ingesting an empty file first.
    writeFileSync(file, "");
    await ingest(file);
    appendFileSync(file, line.repeat(10));
    const per = line.length * 3 + 10; // room for 3 whole lines per tick
    let total = 0;
    for (let i = 0; i < 5; i++) {
      const res = await ingest(file, { maxBytes: per });
      if (res.status === "ok") total += res.samples;
    }
    expect(total).toBe(10);
  });

  it("first run on a long log starts near the end and drops the partial first line", async () => {
    const file = fresh();
    const line = entry("/offers");
    writeFileSync(file, line.repeat(10));
    const res = await ingest(file, { maxBytes: line.length * 2 + 5 });
    expect(res).toMatchObject({ samples: 2 });
  });

  it("other hosts, other loggers, junk and samples older than 3 hours are skipped", async () => {
    const file = fresh();
    writeFileSync(
      file,
      [
        entry("/offers", { host: "stats.example.test" }),
        entry("/offers", { at: new Date(NOW.getTime() - 4 * 60 * 60_000) }),
        "not json\n",
        `${JSON.stringify({ logger: "http.handlers.reverse_proxy", msg: "x" })}\n`,
        entry("/offers"),
      ].join(""),
    );
    expect(await ingest(file)).toMatchObject({ samples: 1, skipped: 4 });
  });

  it("the window is the last hour: a sample from 61 minutes ago is kept in Redis but not shown", async () => {
    const file = fresh();
    writeFileSync(
      file,
      entry("/offers", { at: new Date(NOW.getTime() - 61 * 60_000) }) + entry("/offers"),
    );
    await ingest(file);
    expect((await routeRow("GET /offers"))?.requests).toBe(1);
    expect(await limiterRedis().exists(minuteKey(nowMinute - 61))).toBe(1);
  });
});
