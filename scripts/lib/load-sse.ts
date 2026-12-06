/**
 * The SSE side of the launch-tier load test (P2-16 step I, AC4; ARCHITECTURE §12.1: 1,000 concurrent SSE, delivery
 * p95 < 3 s). `tests/load/sse-hold.ts` runs it; `scripts/load-launch.ts` starts it beside k6.
 *
 * - **Streams.** One shop stream per load staff member (the scan shop; ≤ the hub's 50 per shop), then one own stream
 *   per load customer (the hub keeps 5 per user, and the per-user connect limit isn't the thing under test). Fewer
 *   distinct users than the target → the run reports how many it is short, never doubles up.
 * - **The real client.** Each stream is the app's own `createRealtimeClient` (backoff, `retry:`, dead-stream
 *   detection), given a `fetch` that adds the session cookie and staging's basic auth, and that reads a copy of the
 *   stream to log how it ended (`closed:<reason>`, `dropped`, `network-error`, `http-<status>`). Every reconnect
 *   is counted with that cause (edge case: Cloudflare or Caddy idle cuts show up as `dropped`), never hidden.
 * - **Delivery.** Probe customers (scan-shop members kept out of k6's traffic) send "Request points"; the time from
 *   the action's answer to `request_created` on a held shop stream is one sample (the worker's outbox relay and
 *   Redis included), the owner's approval to `request_decided` on the customer's own stream another. One process,
 *   one clock. A probe event not seen within 30 s is lost (reported, fails the run).
 * Output: counts and timings only (no cookie, token or id).
 */
import { createRealtimeClient } from "@/lib/realtime/client";
import { createSseParser } from "@/lib/realtime/sse-parser";
import {
  DEFAULT_PROBES,
  REQUESTS_PER_DAY,
  SCAN_SHOP_INDEX,
  cookieHeader,
  customerShop,
} from "../../tests/load/lib/load-map.js";
import {
  actionIdIn,
  actionOutcome,
  chunkPaths,
  flightString,
} from "../../tests/load/lib/next-actions.js";

export type HoldConfig = {
  baseUrl: string;
  connections: number;
  durationMs: number;
  rampMs: number;
  probes: number;
  probeEveryMs: number;
  probeTimeoutMs: number;
  deliveryP95Ms: number;
};

/** The hub's per-shop cap (src/server/realtime/process-hub.ts REALTIME_CAPS.perShop). */
const PER_SHOP_STREAMS = 50;

function duration(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const m = /^(\d+)(ms|s|m)$/.exec(value);
  if (!m) throw new Error(`${name} must look like 900ms, 45s or 15m`);
  const n = Number(m[1]);
  return m[2] === "ms" ? n : m[2] === "s" ? n * 1_000 : n * 60_000;
}

function count(name: string, value: string | undefined, fallback: number, min: number): number {
  if (value === undefined || value === "") return fallback;
  if (!/^\d{1,6}$/.test(value) || Number(value) < min)
    throw new Error(`${name} must be a whole number ≥ ${String(min)}`);
  return Number(value);
}

export function parseHoldConfig(env: Readonly<Record<string, string | undefined>>): HoldConfig {
  return {
    baseUrl: (env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, ""),
    connections: count("SSE_CONNECTIONS", env.SSE_CONNECTIONS, 1_000, 1),
    durationMs: duration("DURATION", env.DURATION, 15 * 60_000),
    rampMs: duration("RAMP", env.RAMP, 120_000),
    probes: count("PROBES", env.PROBES, DEFAULT_PROBES, 0),
    probeEveryMs: duration("PROBE_EVERY", env.PROBE_EVERY, 5_000),
    probeTimeoutMs: 30_000,
    deliveryP95Ms: 3_000,
  };
}

/** `load-seed sessions` output (scripts/lib/load-sessions.ts LoadTokens): cookie values, the name once. */
export type LoadTokenFile = {
  cookieName: string;
  staff: { shopId: string; role: "owner" | "staff"; cookie: string }[];
  customers: { userId: string; cookie: string }[];
};
export type PlannedStream = { path: string; cookie: string };
export type StreamPlan = {
  streams: PlannedStream[];
  short: number;
  probes: { userId: string; cookie: string; shopId: string }[];
  approver: LoadTokenFile["staff"][number] | null;
};

export function planStreams(file: LoadTokenFile, target: number, probes: number): StreamPlan {
  // From here on a cookie is the whole `<name>=<value>` header.
  const tokens = {
    staff: file.staff.map((s) => ({ ...s, cookie: cookieHeader(file, s.cookie) })),
    customers: file.customers.map((c) => ({ ...c, cookie: cookieHeader(file, c.cookie) })),
  };
  const shopStreams = tokens.staff
    .slice(0, PER_SHOP_STREAMS)
    .map((s) => ({ path: `/api/sse/shop/${s.shopId}`, cookie: s.cookie }));
  const scanShop = tokens.customers
    .map((c) => ({ ...c, shop: customerShop(c.userId) }))
    .filter((c) => c.shop !== null && c.shop.index === SCAN_SHOP_INDEX);
  const probeList = scanShop
    .slice(0, probes)
    .map((c) => ({ userId: c.userId, cookie: c.cookie, shopId: c.shop?.shopId ?? "" }));
  const probeUsers = new Set(probeList.map((p) => p.userId));
  // Probes first, so their streams are always among those held.
  const ordered = [...probeList, ...tokens.customers.filter((c) => !probeUsers.has(c.userId))];
  const own = ordered
    .slice(0, Math.max(0, target - shopStreams.length))
    .map((c) => ({ path: "/api/sse/me", cookie: c.cookie }));
  const streams = [...shopStreams, ...own].slice(0, target);
  return {
    streams,
    short: target - streams.length,
    probes: probeList,
    approver: tokens.staff.find((s) => s.role === "owner") ?? tokens.staff[0] ?? null,
  };
}

/**
 * Probe customers in turn, each at most `cap` times (a member may ask a shop for points 5 times a UK day); null
 * once all are used up, so probing stops (reported) instead of failing on the cap.
 */
export class ProbePool<T> {
  private turn = 0;
  private readonly uses: number[];
  constructor(
    private readonly items: readonly T[],
    private readonly cap: number,
  ) {
    this.uses = items.map(() => 0);
  }

  next(): T | null {
    for (let tried = 0; tried < this.items.length; tried++) {
      const i = this.turn++ % this.items.length;
      if ((this.uses[i] ?? 0) < this.cap) {
        this.uses[i] = (this.uses[i] ?? 0) + 1;
        return this.items[i] ?? null;
      }
    }
    return null;
  }
}

/** Nearest-rank percentile; null for no samples. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ??
    null
  );
}

export type ReconnectSummary = {
  attempts: number;
  reconnects: number;
  causes: Record<string, number>;
};

/** Connection attempts per stream; every attempt after a stream's first is a reconnect, logged with its cause. */
export class ReconnectLog {
  private readonly started = new Set<string>();
  private readonly lastEnd = new Map<string, string>();
  private attempts = 0;
  private reconnects = 0;
  private readonly causes: Record<string, number> = {};

  attempt(stream: string): void {
    this.attempts++;
    if (!this.started.has(stream)) {
      this.started.add(stream);
      return;
    }
    this.reconnects++;
    const cause = this.lastEnd.get(stream) ?? "unknown";
    this.lastEnd.delete(stream);
    this.causes[cause] = (this.causes[cause] ?? 0) + 1;
  }

  ended(stream: string, cause: string): void {
    this.lastEnd.set(stream, cause);
  }

  summary(): ReconnectSummary {
    return { attempts: this.attempts, reconnects: this.reconnects, causes: { ...this.causes } };
  }
}

type Channel = "shop" | "user";
export type DeliverySummary = Record<Channel, { samples: number[]; lost: number }>;

/** Probe events awaited per channel: the time from the action's answer to the event, or lost after the timeout. */
export class ProbeTracker {
  private readonly waiting = new Map<string, number>();
  private readonly result: DeliverySummary = {
    shop: { samples: [], lost: 0 },
    user: { samples: [], lost: 0 },
  };

  constructor(private readonly timeoutMs: number) {}

  expect(channel: Channel, requestId: string, at: number): void {
    this.waiting.set(`${channel}:${requestId}`, at);
  }

  /** True when this event was awaited (and is now counted). */
  seen(channel: Channel, requestId: string, at: number): boolean {
    const key = `${channel}:${requestId}`;
    const since = this.waiting.get(key);
    if (since === undefined) return false;
    this.waiting.delete(key);
    this.result[channel].samples.push(at - since);
    return true;
  }

  sweep(now: number): void {
    for (const [key, since] of this.waiting)
      if (now - since > this.timeoutMs) {
        this.waiting.delete(key);
        this.result[key.startsWith("shop:") ? "shop" : "user"].lost++;
      }
  }

  summary(): DeliverySummary {
    return {
      shop: { samples: [...this.result.shop.samples], lost: this.result.shop.lost },
      user: { samples: [...this.result.user.samples], lost: this.result.user.lost },
    };
  }
}

export type HoldSummary = {
  target: number;
  opened: number;
  short: number;
  peakOpen: number;
  openAtEnd: number;
  reconnects: ReconnectSummary;
  delivery: DeliverySummary;
  /** Failed probe steps by cause (`request:<code>`, `approve:<code>`, `request:status-<status>`, `…:http-<n>`). */
  probeErrors: Record<string, number>;
};

export function holdVerdict(s: HoldSummary, p95Ms: number): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (s.short > 0) reasons.push(`${String(s.short)} streams short of ${String(s.target)}`);
  if (s.opened < s.target - s.short)
    reasons.push(`${String(s.target - s.short - s.opened)} streams never opened`);
  for (const ch of ["shop", "user"] as const) {
    const d = s.delivery[ch];
    const p95 = percentile(d.samples, 95);
    if (p95 === null) reasons.push(`${ch} delivery never measured`);
    else if (p95 >= p95Ms)
      reasons.push(`${ch} delivery p95 ${String(p95)} ms ≥ ${String(p95Ms)} ms`);
    if (d.lost > 0) reasons.push(`${ch}: ${String(d.lost)} probe event(s) lost`);
  }
  const failed = Object.values(s.probeErrors).reduce((a, b) => a + b, 0);
  if (failed > 0)
    reasons.push(`${String(failed)} probe action(s) failed (${causeList(s.probeErrors)})`);
  return { pass: reasons.length === 0, reasons };
}

const ms = (v: number | null): string => (v === null ? "-" : `${String(v)}ms`);

const causeList = (causes: Record<string, number>): string =>
  Object.entries(causes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(", ");

export function holdSummaryLines(s: HoldSummary, p95Ms = 3_000): string[] {
  const causes = causeList(s.reconnects.causes);
  const lines = [
    `sse-hold: streams target ${String(s.target)} opened ${String(s.opened)} short ${String(s.short)} peak ${String(
      s.peakOpen,
    )} at-end ${String(s.openAtEnd)}`,
    `sse-hold: reconnects ${String(s.reconnects.reconnects)}${causes ? ` (${causes})` : ""} attempts ${String(
      s.reconnects.attempts,
    )}`,
  ];
  for (const ch of ["shop", "user"] as const) {
    const d = s.delivery[ch];
    lines.push(
      `sse-hold: delivery ${ch} n ${String(d.samples.length)} p50 ${ms(percentile(d.samples, 50))} p95 ${ms(
        percentile(d.samples, 95),
      )} max ${ms(d.samples.length ? Math.max(...d.samples) : null)} lost ${String(d.lost)}`,
    );
  }
  const probeFails = causeList(s.probeErrors);
  lines.push(`sse-hold: probe errors ${probeFails || "0"}`);
  const v = holdVerdict(s, p95Ms);
  lines.push(v.pass ? "sse-hold: verdict pass" : `sse-hold: verdict fail: ${v.reasons.join("; ")}`);
  return lines;
}

// ---- The run (real network; exercised by the dry run against `pnpm start`, step I) ----

export type HoldDeps = {
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  basicAuth: string;
};

function withAuth(deps: HoldDeps, cookie: string, extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  h.set("Cookie", cookie);
  if (deps.basicAuth) h.set("Authorization", deps.basicAuth);
  return h;
}

/** A server action's id, found through the chunks `path` loads (one level of chunk references down). */
export async function findActionId(
  deps: HoldDeps,
  baseUrl: string,
  path: string,
  cookie: string,
  exportName: string,
): Promise<string | null> {
  const res = await deps.fetch(`${baseUrl}${path}`, {
    headers: withAuth(deps, cookie),
    redirect: "manual",
  });
  if (res.status !== 200) return null;
  const seen = new Set<string>();
  let level = chunkPaths(await res.text());
  for (let depth = 0; depth < 2 && level.length > 0; depth++) {
    const next: string[] = [];
    for (const chunk of level) {
      if (seen.has(chunk) || seen.size >= 150) continue;
      seen.add(chunk);
      const js = await deps.fetch(`${baseUrl}${chunk}`, { headers: withAuth(deps, "") });
      if (js.status !== 200) continue;
      const body = await js.text();
      const id = actionIdIn(body, exportName);
      if (id) return id;
      next.push(...chunkPaths(body));
    }
    level = next;
  }
  return null;
}

/** Calls a server action as the browser does: the flight body when it answered ok, else the cause. */
async function callAction(
  deps: HoldDeps,
  baseUrl: string,
  path: string,
  cookie: string,
  id: string,
  input: unknown,
): Promise<{ body: string } | { cause: string }> {
  const res = await deps.fetch(`${baseUrl}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: withAuth(deps, cookie, {
      Accept: "text/x-component",
      "Content-Type": "text/plain;charset=UTF-8",
      "Next-Action": id,
      Origin: baseUrl,
    }),
    body: JSON.stringify([input]),
  });
  const body = await res.text();
  if (res.status !== 200) return { cause: `http-${String(res.status)}` };
  const outcome = actionOutcome(body);
  return outcome.kind === "ok" ? { body } : { cause: outcome.code ?? "no-answer" };
}

/** Holds the planned streams for the configured time, probing delivery; returns the summary. */
export async function runHold(
  cfg: HoldConfig,
  tokens: LoadTokenFile,
  deps: HoldDeps,
): Promise<HoldSummary> {
  const plan = planStreams(tokens, cfg.connections, cfg.probes);
  const log = new ReconnectLog();
  const tracker = new ProbeTracker(cfg.probeTimeoutMs);
  const everOpen = new Set<number>();
  const openNow = new Set<number>();
  let peakOpen = 0;
  let stopping = false;
  const probeErrors: Record<string, number> = {};
  const probeFailed = (cause: string): void => {
    probeErrors[cause] = (probeErrors[cause] ?? 0) + 1;
  };

  const probeUser = new Map(plan.probes.map((p) => [p.cookie, p]));
  const clients = plan.streams.map((s, i) => {
    const key = String(i);
    const probe = probeUser.get(s.cookie);
    const channel: Channel = s.path === "/api/sse/me" ? "user" : "shop";
    const streamFetch: typeof fetch = async (url, init) => {
      log.attempt(key);
      let res: Response;
      try {
        res = await deps.fetch(url, { ...init, headers: withAuth(deps, s.cookie, init?.headers) });
      } catch (err) {
        if (!stopping) log.ended(key, "network-error");
        throw err;
      }
      if (res.status !== 200 || !res.body) {
        log.ended(key, `http-${String(res.status)}`);
        return res;
      }
      const [mine, theirs] = res.body.tee();
      void (async () => {
        const end: { closed: string | null } = { closed: null };
        const parser = createSseParser({
          onRetry: () => undefined,
          onMessage: (m) => {
            if (m.event !== "closed") return;
            try {
              end.closed = `closed:${String((JSON.parse(m.data) as { reason?: unknown }).reason)}`;
            } catch {
              end.closed = "closed:?";
            }
          },
        });
        const reader = theirs.pipeThrough(new TextDecoderStream()).getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(value);
          }
        } catch {
          // aborted by the client (dead stream, stop) or the network dropped
        }
        if (!stopping) log.ended(key, end.closed ?? "dropped");
      })();
      return new Response(mine, { status: res.status, headers: res.headers });
    };
    return createRealtimeClient({
      url: `${cfg.baseUrl}${s.path}`,
      fetch: streamFetch,
      refetch: () => undefined,
      onSignedOut: () => {
        log.ended(key, "signed-out");
      },
      onState: (state) => {
        if (state === "open") {
          everOpen.add(i);
          openNow.add(i);
          peakOpen = Math.max(peakOpen, openNow.size);
        } else openNow.delete(i);
      },
      onEvent: (type, data) => {
        const requestId = (data as { requestId?: unknown }).requestId;
        if (typeof requestId !== "string") return;
        if (channel === "shop" && type === "request_created")
          tracker.seen("shop", requestId, deps.now());
        if (channel === "user" && probe && type === "request_decided")
          tracker.seen("user", requestId, deps.now());
      },
    });
  });

  // Ramp the connects (connect limits and the hub's caps are per minute and per process, not per burst test).
  const gap = clients.length > 0 ? cfg.rampMs / clients.length : 0;
  for (const c of clients) {
    c.start();
    if (gap > 0) await deps.sleep(gap);
  }
  deps.log(`sse-hold: ${String(clients.length)} streams started (short ${String(plan.short)})`);

  const ids = { request: null as string | null, approve: null as string | null };
  const first = plan.probes[0];
  if (first && plan.approver) {
    ids.request = await findActionId(
      deps,
      cfg.baseUrl,
      `/shops/${first.shopId}`,
      first.cookie,
      "requestPointsAction",
    );
    ids.approve = await findActionId(
      deps,
      cfg.baseUrl,
      "/dashboard/requests",
      plan.approver.cookie,
      "approveRequestAction",
    );
  }
  if (!ids.request || !ids.approve) deps.log("sse-hold: probes skipped (action ids not found)");

  // Probing stops one probe timeout before the end, so the last probes get their full time to arrive.
  const end = deps.now() + Math.max(0, cfg.durationMs - cfg.rampMs - cfg.probeTimeoutMs);
  const pool = new ProbePool(plan.probes, REQUESTS_PER_DAY);
  let poolLogged = false;
  while (deps.now() < end) {
    const probe = ids.request && ids.approve ? pool.next() : null;
    if (!probe && !poolLogged && plan.probes.length > 0 && ids.request && ids.approve) {
      poolLogged = true;
      deps.log(
        `sse-hold: probe customers used up (${String(plan.probes.length)} × ${String(REQUESTS_PER_DAY)}); probing stopped`,
      );
    }
    if (probe && plan.approver && ids.request && ids.approve) {
      try {
        const sent = await callAction(
          deps,
          cfg.baseUrl,
          `/shops/${probe.shopId}`,
          probe.cookie,
          ids.request,
          {
            shopId: probe.shopId,
            idempotencyKey: crypto.randomUUID(),
          },
        );
        const requestId = "body" in sent ? flightString(sent.body, "requestId") : null;
        const status = "body" in sent ? flightString(sent.body, "status") : null;
        if (!("body" in sent)) probeFailed(`request:${sent.cause}`);
        else if (!requestId || status !== "pending")
          probeFailed(`request:status-${status ?? "none"}`);
        else {
          tracker.expect("shop", requestId, deps.now());
          const approved = await callAction(
            deps,
            cfg.baseUrl,
            "/dashboard/requests",
            plan.approver.cookie,
            ids.approve,
            { shopId: probe.shopId, requestId, amountPence: 150 },
          );
          if ("body" in approved) tracker.expect("user", requestId, deps.now());
          else probeFailed(`approve:${approved.cause}`);
        }
      } catch {
        probeFailed("network-error");
      }
    }
    tracker.sweep(deps.now());
    await deps.sleep(cfg.probeEveryMs);
  }
  // Let the last probes arrive (or time out), then stop everything.
  await deps.sleep(cfg.probeTimeoutMs);
  tracker.sweep(deps.now() + 1);
  const openAtEnd = openNow.size;
  stopping = true;
  for (const c of clients) c.stop();

  return {
    target: cfg.connections,
    opened: everOpen.size,
    short: plan.short,
    peakOpen,
    openAtEnd,
    reconnects: log.summary(),
    delivery: tracker.summary(),
    probeErrors,
  };
}
