import "server-only";
import type { SystemScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { recordHeartbeat } from "@/server/repos/jobs";

/**
 * Free-tier usage the providers hold (P5-12 criterion 5, ARCHITECTURE §10: "every quota has an alert at 70%"). R2
 * and UptimeRobot send no usage alert we can rely on, so an hourly sweep reads their usage APIs with read-only
 * tokens (H-111) and records each reading as a measured heartbeat (`job_heartbeats.value`); the health monitor turns
 * the readings into `quota.r2_storage`, `quota.r2_ops` and `quota.uptime_monitors` (health-rules.ts).
 *
 * A provider without its token is "not checked" (dev, CI, staging before H-111): nothing is recorded and the System
 * page says so. A configured provider that fails to answer fails the run after the other one is recorded, so the
 * job retries and a persistent failure reaches the dead-letter alert instead of going quiet.
 */

/** The free plans at launch (ARCHITECTURE §10). Decimal GB: the smaller reading of "10 GB" is the safe side. */
export const R2_FREE = {
  storageBytes: 10_000_000_000,
  classA: 1_000_000,
  classB: 10_000_000,
} as const;
export const UPTIMEROBOT_FREE_MONITORS = 50;

export const PROVIDER_HEARTBEATS = {
  r2Storage: "provider:r2-storage",
  r2ClassA: "provider:r2-class-a",
  r2ClassB: "provider:r2-class-b",
  uptimeMonitors: "provider:uptime-monitors",
} as const;

const TIMEOUT_MS = 10_000;

/**
 * Cloudflare's R2 pricing classes by S3 action (developers.cloudflare.com/r2/pricing). Deletes and aborts are free;
 * an action we don't know counts as Class A, the scarcer allowance, so an unknown action can only alert early.
 */
const CLASS_B = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);
const FREE_ACTIONS = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"]);

export function r2ActionClass(actionType: string): "A" | "B" | "free" {
  if (FREE_ACTIONS.has(actionType)) return "free";
  return CLASS_B.has(actionType) ? "B" : "A";
}

/** The Cloudflare account id inside an R2 S3 endpoint (`https://<id>[.eu|.fedramp].r2.cloudflarestorage.com`). */
export function r2AccountId(endpoint: string | undefined): string | null {
  const m = /^https:\/\/([0-9a-f]{32})\.(?:[a-z]+\.)?r2\.cloudflarestorage\.com\/?$/.exec(
    endpoint ?? "",
  );
  return m?.[1] ?? null;
}

/** 00:00 UTC on the 1st: Cloudflare counts R2 operations per calendar month. */
export const utcMonthStart = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

export const R2_USAGE_QUERY = `query MozR2Usage($accountTag: string!, $monthStart: Time!, $dayStart: Time!, $now: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      storage: r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $dayStart, datetime_leq: $now }) {
        max { payloadSize metadataSize }
        dimensions { bucketName }
      }
      operations: r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $monthStart, datetime_leq: $now }) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}`;

export type R2Usage = { storageBytes: number; classA: number; classB: number };

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The GraphQL reply → bytes stored across every bucket of the account (each bucket's largest sample of the last
 * day: errs high) and this month's Class A / B operations. Throws on a GraphQL error or a reply without the account.
 */
export function parseR2Usage(body: unknown): R2Usage {
  const root = record(body);
  const errors = list(root.errors);
  if (errors.length > 0) {
    const first = record(errors[0]).message;
    throw new Error(`Cloudflare GraphQL: ${typeof first === "string" ? first : "error"}`);
  }
  const account = list(record(record(root.data).viewer).accounts)[0];
  if (account === undefined) throw new Error("Cloudflare GraphQL: no account in the reply");
  const perBucket = new Map<string, number>();
  for (const g of list(record(account).storage)) {
    const max = record(record(g).max);
    const bucket = str(record(record(g).dimensions).bucketName);
    const bytes = num(max.payloadSize) + num(max.metadataSize);
    perBucket.set(bucket, Math.max(perBucket.get(bucket) ?? 0, bytes));
  }
  let classA = 0;
  let classB = 0;
  for (const g of list(record(account).operations)) {
    const requests = num(record(record(g).sum).requests);
    const action = str(record(record(g).dimensions).actionType);
    const cls = r2ActionClass(action);
    if (cls === "A") classA += requests;
    else if (cls === "B") classB += requests;
  }
  const storageBytes = [...perBucket.values()].reduce((a, b) => a + b, 0);
  return { storageBytes, classA, classB };
}

export async function fetchR2Usage(opts: {
  accountId: string;
  token: string;
  now: Date;
  fetch?: typeof fetch;
}): Promise<R2Usage> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: R2_USAGE_QUERY,
      variables: {
        accountTag: opts.accountId,
        monthStart: utcMonthStart(opts.now).toISOString(),
        dayStart: new Date(opts.now.getTime() - 86_400_000).toISOString(),
        now: opts.now.toISOString(),
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Cloudflare GraphQL responded ${String(res.status)}`);
  return parseR2Usage(await res.json());
}

/** UptimeRobot `getMonitors` reply → the account's monitor count (`pagination.total`). */
export function parseUptimeMonitors(body: unknown): number {
  const root = record(body);
  if (root.stat !== "ok") {
    const message = record(root.error).message;
    throw new Error(`UptimeRobot: ${typeof message === "string" ? message : "request failed"}`);
  }
  const total = record(root.pagination).total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    throw new Error("UptimeRobot: no monitor total in the reply");
  }
  return total;
}

export async function fetchUptimeMonitors(opts: {
  apiKey: string;
  fetch?: typeof fetch;
}): Promise<number> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch("https://api.uptimerobot.com/v2/getMonitors", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({ api_key: opts.apiKey, format: "json", limit: "1" }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`UptimeRobot responded ${String(res.status)}`);
  return parseUptimeMonitors(await res.json());
}

export type ProviderUsageRun = {
  r2Checked: number;
  uptimeChecked: number;
  notConfigured: number;
};

/**
 * The hourly `provider-usage` sweep. Each configured provider is read and recorded on its own; a failure of either
 * is thrown after both have been tried (the job retries; a lasting failure dead-letters and alerts).
 */
export async function checkProviderUsage(
  scope: SystemScope,
  deps: { fetch?: typeof fetch; now?: Date } = {},
): Promise<ProviderUsageRun> {
  const e = env();
  const now = deps.now ?? new Date();
  const run: ProviderUsageRun = { r2Checked: 0, uptimeChecked: 0, notConfigured: 0 };
  const failures: string[] = [];

  const accountId = e.CLOUDFLARE_ACCOUNT_ID ?? r2AccountId(e.S3_ENDPOINT);
  if (e.CLOUDFLARE_ANALYTICS_TOKEN && accountId) {
    try {
      const usage = await fetchR2Usage({
        accountId,
        token: e.CLOUDFLARE_ANALYTICS_TOKEN,
        now,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
      await recordHeartbeat(scope, PROVIDER_HEARTBEATS.r2Storage, usage.storageBytes);
      await recordHeartbeat(scope, PROVIDER_HEARTBEATS.r2ClassA, usage.classA);
      await recordHeartbeat(scope, PROVIDER_HEARTBEATS.r2ClassB, usage.classB);
      run.r2Checked = 1;
    } catch (err) {
      log().warn({ err, provider: "r2" }, "provider usage not read");
      failures.push("r2");
    }
  } else {
    run.notConfigured += 1;
  }

  if (e.UPTIMEROBOT_READONLY_KEY) {
    try {
      const monitors = await fetchUptimeMonitors({
        apiKey: e.UPTIMEROBOT_READONLY_KEY,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
      await recordHeartbeat(scope, PROVIDER_HEARTBEATS.uptimeMonitors, monitors);
      run.uptimeChecked = 1;
    } catch (err) {
      log().warn({ err, provider: "uptimerobot" }, "provider usage not read");
      failures.push("uptimerobot");
    }
  } else {
    run.notConfigured += 1;
  }

  if (failures.length > 0) throw new Error(`provider usage not read: ${failures.join(", ")}`);
  return run;
}
