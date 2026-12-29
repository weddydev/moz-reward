import "server-only";
import { londonDay } from "@/lib/format-date";
import { BROWSER_SENTRY_DSN, scrubEvent } from "@/lib/sentry-scrub";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { countSentryEvent } from "@/server/ops/usage";
import { readBody } from "@/server/security/body";
import { ipLimit, limit, limiterRedis } from "@/server/security/rate-limit";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { parseBrowserEvent } from "./browser-event";

/**
 * `/api/monitoring` (P0-13): the browser SDK's tunnel. The browser posts its Sentry envelope here instead of to
 * sentry.io, so the CSP needs no third-party `connect-src`, ad blockers don't hide errors, and the server gets a
 * second look before anything leaves:
 *  - same origin only; at most 64 KB; 20 envelopes per IP per minute (Redis down → dropped, fail-closed);
 *  - the envelope must name the browser's placeholder DSN; it is forwarded to the project of the server's
 *    SENTRY_DSN only (never an open relay), and the real DSN never ships in the bundle;
 *  - one `event` item per envelope passes (no sessions, replays, attachments, profiles), rebuilt from an allowlist of
 *    fields (browser-event.ts; anything malformed is a 400, never a throw: that would report an error of ours and
 *    spend the server's error budget and alert mail on a stranger's junk), scrubbed again (a stale
 *    bundle can't leak), sampled like the server's events, within the browser budget (takeBrowserBudget) and
 *    counted for the 70% quota alert only when Sentry accepted it;
 *  - the reply is always 204/4xx from us; the upstream status is never echoed.
 * Without SENTRY_DSN (local, tests) envelopes are accepted and dropped.
 */
export const TUNNEL_MAX_BYTES = 64 * 1024;
const TUNNEL_LIMIT = { max: 20, windowSec: 60 } as const;
const BROWSER_WINDOW_MS = 10 * 60_000;
const BROWSER_PER_WINDOW = 20;
const FORWARD_TIMEOUT_MS = 3_000;

/** Posts the envelope; true when Sentry accepted it (a 429 over quota is not counted as sent). */
type Forward = (url: string, body: string) => Promise<boolean>;

const defaultForward: Forward = async (url, body) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body,
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
  });
  await res.body?.cancel();
  return res.ok;
};

const noContent = (): Response => new Response(null, { status: 204 });
const refuse = (status: number): Response => new Response(null, { status });

/** The envelope as text, or why there is none: over the limit (413), or cut off while it was sent (400). */
async function readLimited(request: Request): Promise<string | 413 | 400> {
  try {
    return (await readBody(request, TUNNEL_MAX_BYTES)).toString("utf8");
  } catch (err) {
    return isAppError(err) && err.code === "PAYLOAD_TOO_LARGE" ? 413 : 400;
  }
}

/**
 * The envelope's first `event` item, scrubbed and stamped server-side, as a new envelope for the real DSN.
 * One event per envelope (the browser SDK sends one); other item types (sessions, client reports, replays,
 * attachments) are dropped. Tags are the server's own. Null when the envelope or its event is malformed.
 */
export function filterEnvelope(
  raw: string,
  realDsn = "",
): { body: string; events: number; dsn: unknown } | null {
  const lines = raw.split("\n");
  let header: { dsn?: unknown; sent_at?: unknown } | null;
  try {
    header = JSON.parse(lines[0] ?? "") as { dsn?: unknown; sent_at?: unknown } | null;
  } catch {
    return null;
  }
  if (header === null) return null;
  const out = [
    JSON.stringify({
      dsn: realDsn,
      ...(typeof header.sent_at === "string" ? { sent_at: header.sent_at } : {}),
    }),
  ];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    let itemHeader: { type?: unknown } | null;
    let payload: unknown;
    try {
      itemHeader = JSON.parse(lines[i] ?? "") as { type?: unknown } | null;
      payload = JSON.parse(lines[i + 1] ?? "");
    } catch {
      return null;
    }
    if (itemHeader === null) return null;
    if (itemHeader.type !== "event") continue;
    const event = parseBrowserEvent(payload);
    if (event === null) return null;
    const e = env();
    const stamped = {
      ...scrubEvent(event),
      environment: e.APP_ENV,
      ...(e.APP_RELEASE ? { release: e.APP_RELEASE } : {}),
      tags: { process: "browser" },
    };
    out.push(JSON.stringify({ type: "event" }), JSON.stringify(stamped));
    return { body: `${out.join("\n")}\n`, events: 1, dsn: header.dsn };
  }
  return { body: "", events: 0, dsn: header.dsn };
}

/** The DSN named in the envelope header, read before anything else is parsed or counted. */
function headerDsn(raw: string): unknown {
  const first = raw.slice(0, raw.indexOf("\n") === -1 ? raw.length : raw.indexOf("\n"));
  try {
    return (JSON.parse(first) as { dsn?: unknown }).dsn;
  } catch {
    return undefined;
  }
}

/**
 * Browser events' own budget (security review HIGH-1), shared by every web process in redis-queue and separate
 * from the server's per-process cap, so junk posted to this public endpoint can neither silence the server's
 * reporting nor eat the month's quota: ≤ 20 per 10 min and ≤ SENTRY_BROWSER_DAILY_CAP per UK day (≤ 1,800 a
 * month at the default 60). Redis down = dropped.
 */
async function takeBrowserBudget(now = new Date()): Promise<boolean> {
  const prefix = `${env().REDIS_KEY_PREFIX}usage:sentry-browser`;
  const tenMin = Math.floor(now.getTime() / BROWSER_WINDOW_MS);
  const day = londonDay(now);
  try {
    const [[, inWindow], , [, inDay]] = (await limiterRedis()
      .multi()
      .incr(`${prefix}:w:${String(tenMin)}`)
      .pexpire(`${prefix}:w:${String(tenMin)}`, BROWSER_WINDOW_MS * 2)
      .incr(`${prefix}:d:${day}`)
      .expire(`${prefix}:d:${day}`, 2 * 24 * 60 * 60)
      .exec()) as [[unknown, number], unknown, [unknown, number], unknown];
    return inWindow <= BROWSER_PER_WINDOW && inDay <= env().SENTRY_BROWSER_DAILY_CAP;
  } catch {
    return false;
  }
}

/** sentry.io envelope endpoint for a DSN: `https://<key>@<host>/<project>` → `https://<host>/api/<project>/envelope/`. */
export function envelopeUrl(dsn: string): string {
  const u = new URL(dsn);
  const project = u.pathname.replace(/^\/+/, "");
  return `${u.protocol}//${u.host}/api/${project}/envelope/`;
}

export async function tunnelResponse(
  request: Request,
  deps: { dsn?: string | undefined; forward?: Forward; budget?: () => Promise<boolean> } = {},
): Promise<Response> {
  try {
    assertSameOrigin(request);
  } catch (err) {
    if (isAppError(err)) return refuse(403);
    throw err;
  }
  const policy = ipLimit("sentry-tunnel", clientIp(request.headers), TUNNEL_LIMIT);
  if (policy) {
    const verdict = await limit({ ...policy, onError: "closed" });
    if (!verdict.ok) return refuse(429);
  }
  const raw = await readLimited(request);
  if (typeof raw === "number") return refuse(raw);
  // The placeholder DSN first: nothing else is parsed, counted or budgeted for an envelope that isn't ours.
  if (headerDsn(raw) !== BROWSER_SENTRY_DSN) return refuse(400);
  const dsn = "dsn" in deps ? deps.dsn : env().SENTRY_DSN;
  if (!dsn) return noContent();
  const filtered = filterEnvelope(raw, dsn);
  if (!filtered) return refuse(400);
  if (filtered.events === 0) return noContent();
  if (Math.random() >= env().SENTRY_ERROR_SAMPLE_RATE) return noContent();
  if (!(await (deps.budget ?? takeBrowserBudget)())) return noContent();
  try {
    const accepted = await (deps.forward ?? defaultForward)(envelopeUrl(dsn), filtered.body);
    if (accepted) countSentryEvent();
  } catch (err) {
    log().warn({ err }, "sentry tunnel: forward failed (event dropped)");
  }
  return noContent();
}
