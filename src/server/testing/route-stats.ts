import "server-only";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestAccessLog } from "@/server/ops/route-stats";

/**
 * P5-12 (C-305), test API only: the E2E server runs no worker and no Caddy, so this writes a few Caddy-shaped
 * access-log lines to a scratch file and feeds them through the real ingest (a new file reads from byte 0).
 * Three hits on one shop code page (one slow), one 503 on the ready check.
 */
export async function seedRouteStats(now = new Date()): Promise<{ samples: number }> {
  const ts = now.getTime() / 1000;
  const line = (uri: string, status: number, sec: number): string =>
    JSON.stringify({
      level: "info",
      ts,
      logger: "http.log.access.log0",
      msg: "handled request",
      request: { proto: "HTTP/2.0", method: "GET", host: "e2e.invalid", uri },
      bytes_read: 0,
      duration: sec,
      size: 10,
      status,
    });
  const dir = mkdtempSync(join(tmpdir(), "moz-route-stats-e2e-"));
  try {
    const file = join(dir, "access.log");
    writeFileSync(
      file,
      [
        line("/s/E2ECODE1", 200, 0.03),
        line("/s/E2ECODE2", 200, 0.04),
        line("/s/E2ECODE3", 200, 1.2),
        line("/api/health/ready", 503, 0.004),
        "",
      ].join("\n"),
    );
    const res = await ingestAccessLog({ file, host: null, now });
    return { samples: res.status === "ok" ? res.samples : 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
