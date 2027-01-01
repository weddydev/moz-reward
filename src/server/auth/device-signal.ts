import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { and, asc, count, eq, gte, lt, sql } from "drizzle-orm";
import { headers as requestHeaders } from "next/headers";
import { after } from "next/server";
import { browserFamily, type DeviceBrowserFamily } from "@/lib/fraud/device";
import {
  authScope,
  type CustomerScope,
  type ShopScope,
  type SystemScope,
} from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { accounts, adminMembers, deviceSignals, shopStaff } from "@/server/db/schema";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { poolFor, transaction, withScope } from "@/server/repos/_base";
import { purposeKey } from "@/server/security/keys";
import { clientIp, type TrustedProxy } from "@/server/security/request";
import { REVIEW_USER_ID } from "./review-account";

/**
 * Device signals for the fraud rules (P1-12; P4-08 C-102, plan §3 "Device signals"; COMPLIANCE §2.8: fraud and
 * security only, DPIA §7 option b). Server-side only: no cookie, no client script, nothing read from the device.
 *
 * A signal is the browser family (never the raw User-Agent), an HMAC of the client IP under its own HKDF purpose
 * `device-ip` (never the audit log's `ip-hash`, M2; IPv6 by its /64, S3; unknown IP → NULL, never matched, M4) and,
 * only while `FRAUD_DEVICE_FINGERPRINT=on` (off by default, H1), an HMAC of a few request headers under `device-fp`
 * (a passive fingerprint, M3). Rows are written only through the definers of migration `p4_08_fraud` and read back
 * only as counts by the worker. Captured at sign-in (the auth hook, moz_auth), at an approval (the approver) and at
 * a points request (the customer), each with its `source` (S2).
 *
 * Capture never sits on the action's path (S5): it runs after the response where Next allows (`after()`), detached
 * otherwise, gives up after {@link DEVICE_CAPTURE_TIMEOUT_MS} (and the database statement with it), and every error
 * is logged and reported, never thrown. Only fraud jobs, the auth hook and the approvals / point-requests services
 * may import this module (ESLint `deviceSignalRule` + the static test device-signal-imports.test.ts).
 *
 * P1-12's session comparison (`sharedDeviceSessions`, migration 0043) stays for the referral screen (P3-11).
 */

/**
 * How far back a session counts as "seen" for the referral screen's session comparison (P1-12). Fixed in the SQL
 * function (a caller can't widen it); fraud-award-check.test.ts pins both to 30. Device signals keep 90 days
 * (`FRAUD_LIMITS.deviceLookbackDays`).
 */
export const DEVICE_LOOKBACK_DAYS = 30;

/** A capture gives up after this long (plan §3, S5); the database statement is cancelled at the same bound. */
export const DEVICE_CAPTURE_TIMEOUT_MS = 200;

export type DeviceSignalSource = "sign_in" | "approval" | "request";
export type DeviceCaptureOutcome = "recorded" | "capped" | "skipped" | "failed" | "timeout";

export type DeviceSignal = {
  browser: DeviceBrowserFamily;
  /** HMAC-SHA256 of the client IP (IPv6 by /64), or null when the client IP is unknown (M4). */
  ipHash: Buffer | null;
  /** HMAC-SHA256 of the header fingerprint, or null while the switch is off (the default, H1). */
  fpHash: Buffer | null;
};

/** The eight 16-bit groups of a valid IPv6 address (zone id dropped, a dotted IPv4 tail folded in). */
function ipv6Groups(address: string): number[] {
  let text = (address.split("%")[0] ?? "").toLowerCase();
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number];
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const parse = (part: string): number[] =>
    part === "" ? [] : part.split(":").map((g) => parseInt(g, 16));
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<number>(zeros).fill(0), ...right];
}

/**
 * What the IP hash is computed over: an IPv4 address as it is, an IPv6 address by its /64 prefix (one household or
 * phone rotates within it, S3), an IPv4-mapped IPv6 address as its IPv4. Anything that isn't an address ("local",
 * "unknown", blank) is null: an unknown client IP is never a shared value (M4).
 */
export function deviceIpKey(ip: string): string | null {
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return null;
  const g = ipv6Groups(ip);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const [hi = 0, lo = 0] = g.slice(6);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join(".");
  }
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(":")}::/64`;
}

const hmac = (purpose: "device-ip" | "device-fp", text: string): Buffer =>
  createHmac("sha256", purposeKey(purpose)).update(text).digest();

/**
 * The signal of one request. `trusted` is the proxy setting the client IP is read under (SECURITY §6);
 * `fingerprint` defaults to the `FRAUD_DEVICE_FINGERPRINT` switch.
 */
export function deviceSignalFromHeaders(
  headers: Headers,
  opts: { trusted: TrustedProxy; fingerprint?: boolean },
): DeviceSignal {
  const ipKey = deviceIpKey(clientIp(headers, opts.trusted));
  const fingerprint = opts.fingerprint ?? env().FRAUD_DEVICE_FINGERPRINT === "on";
  const fpText = [
    headers.get("user-agent"),
    headers.get("accept-language"),
    headers.get("sec-ch-ua-platform"),
    headers.get("sec-ch-ua-mobile"),
  ]
    .map((v) => v ?? "")
    .join("\n");
  return {
    browser: browserFamily(headers.get("user-agent")),
    ipHash: ipKey === null ? null : hmac("device-ip", ipKey),
    fpHash: fingerprint ? hmac("device-fp", fpText) : null,
  };
}

/** Postgres cancelled the statement (statement_timeout) or gave up on a lock: the capture's own bound. */
const cancelledByBound = (err: unknown): boolean => {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return code === "57014" || code === "55P03";
};

/**
 * Runs one capture with its bound: `recorded` (a row written or refreshed), `capped` (the definer's daily cap, no
 * row: not an error, the device sweep flags it), `skipped` (the capture chose not to record: a team member's
 * sign-in before its second factor), `timeout` (gave up, logged) or `failed` (logged and reported).
 * Never throws and never waits longer than the timeout.
 */
export async function captureDeviceSignal(
  source: DeviceSignalSource,
  record: () => Promise<boolean | "skipped">,
): Promise<DeviceCaptureOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const state = { timedOut: false };
  const timeout = new Promise<DeviceCaptureOutcome>((resolve) => {
    timer = setTimeout(() => {
      state.timedOut = true;
      resolve("timeout");
    }, DEVICE_CAPTURE_TIMEOUT_MS);
  });
  const work = (async (): Promise<DeviceCaptureOutcome> => {
    try {
      const done = await record();
      if (done === "skipped") return "skipped";
      return done ? "recorded" : "capped";
    } catch (err) {
      if (state.timedOut || cancelledByBound(err)) return "timeout";
      log().error({ err, source }, "device signal capture failed (the action went ahead)");
      reportUnexpected(err, { where: `device-signal:${source}` });
      return "failed";
    }
  })();
  const outcome = await Promise.race([work, timeout]);
  clearTimeout(timer);
  if (outcome === "timeout") {
    log().warn(
      { source, timeoutMs: DEVICE_CAPTURE_TIMEOUT_MS },
      "device signal capture timed out (the action went ahead)",
    );
  }
  return outcome;
}

/**
 * Tests only (APP_ENV=test): the proxy setting and request headers a capture reads, since a test has no Next request
 * (and runs with TRUSTED_PROXY=none, under which every client IP is unknown). `undefined` restores the default.
 */
type DeviceContext = { trusted: TrustedProxy; headers?: Headers; fingerprint?: boolean };
let testContext: DeviceContext | undefined;

export function setDeviceTestContext(ctx: DeviceContext | undefined): void {
  if (ctx !== undefined && env().APP_ENV !== "test") {
    throw new Error("setDeviceTestContext is for tests only");
  }
  testContext = ctx;
}

/** Captures started in the test environment, so a test can wait for them (`settleDeviceSignals`). */
const started: Promise<DeviceCaptureOutcome>[] = [];

/**
 * Starts a capture off the action's path: after the response inside a Next request, detached outside one (tests,
 * scripts). The statement is bounded in the database too, so a capture that gave up never writes later.
 */
type RecordFn = (tx: Transaction) => Promise<boolean | "skipped">;

function schedule(
  source: DeviceSignalSource,
  record: RecordFn,
  open: (fn: RecordFn) => Promise<boolean | "skipped">,
): void {
  let done: Promise<unknown> = Promise.resolve();
  const bounded = (): Promise<boolean | "skipped"> => {
    const run = open(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${String(DEVICE_CAPTURE_TIMEOUT_MS)}, true)`,
      );
      return record(tx);
    });
    done = run.catch(() => undefined);
    return run;
  };
  const outcome = captureDeviceSignal(source, bounded);
  if (env().APP_ENV === "test") {
    // Settled only once the database has finished too, so a test sees the final state.
    started.push(
      outcome.then(async (o) => {
        await done;
        return o;
      }),
    );
  }
  void outcome;
}

const runAfter = (work: () => void): void => {
  try {
    after(work);
  } catch {
    work();
  }
};

/** Tests: waits for every capture started since the last call and returns their outcomes in order. */
export function settleDeviceSignals(): Promise<DeviceCaptureOutcome[]> {
  return Promise.all(started.splice(0));
}

const SIGN_IN_SCOPE = authScope(
  "identity: record a sign-in's hashed device signal for the fraud rules (C-102)",
);

/**
 * Which kind of account a sign-in signal belongs to, by the roles it holds: an admin row → `admin`, any team row
 * (active or not) → `team`, else `customer` (rule 6 counts customer accounts only). A password credential alone
 * doesn't make an account a team member here; it does make it `privileged` (as for the sign-in rules,
 * `privilegedKind`: only staff and admins have one), which decides whether a sign-in needs its second factor first.
 * Read in the capture's own transaction: a second connection of the small auth pool, asked for while holding one, would
 * leave as many sign-ins at one moment as it has connections all waiting for each other, and everyone else with them.
 */
async function accountKind(
  tx: Transaction,
  userId: string,
): Promise<{ kind: "customer" | "team" | "admin"; privileged: boolean }> {
  const [row] = await tx.execute<{
    admin: boolean;
    team: boolean;
    credential: boolean;
  }>(
    sql`SELECT EXISTS (SELECT 1 FROM ${adminMembers} WHERE ${adminMembers.userId} = ${userId}) AS admin,
               EXISTS (SELECT 1 FROM ${shopStaff} WHERE ${shopStaff.userId} = ${userId}) AS team,
               EXISTS (SELECT 1 FROM ${accounts} WHERE ${accounts.userId} = ${userId}
                         AND ${accounts.providerId} = 'credential') AS credential`,
  );
  const kind = row?.admin ? "admin" : row?.team ? "team" : "customer";
  return { kind, privileged: kind !== "customer" || row?.credential === true };
}

const okOf = (rows: Array<{ ok: boolean | null }>): boolean => rows[0]?.ok === true;

/**
 * The auth hook's capture (session created): a `sign_in` signal for the user just signed in, recorded as moz_auth
 * through `device_signal_record_sign_in`. `headers` null (a server-side call without a request) captures nothing.
 * A staff or admin account records only from its MFA-verified session (`mfaVerified`): the password step alone (the
 * two-factor challenge, or a password-only session) is not a sign-in and plants no signal (P4-08 security review
 * L1). Customers have no second factor and always record.
 */
export function scheduleSignInSignal(
  userId: string,
  headers: Headers | null,
  opts: { mfaVerified: boolean },
): void {
  // W7 (A7): no fingerprint of a Play reviewer's phone.
  if (!headers || userId === REVIEW_USER_ID) return;
  const ctx = testContext;
  runAfter(() => {
    schedule(
      "sign_in",
      async (tx) => {
        const signal = deviceSignalFromHeaders(headers, {
          trusted: ctx?.trusted ?? env().TRUSTED_PROXY,
          ...(ctx?.fingerprint === undefined ? {} : { fingerprint: ctx.fingerprint }),
        });
        const account = await accountKind(tx, userId);
        if (account.privileged && !opts.mfaVerified) return "skipped";
        const scopeKind = account.kind;
        const rows = await tx.execute<{ ok: boolean | null }>(
          sql`SELECT public.device_signal_record_sign_in(${userId}::uuid, ${signal.fpHash}, ${signal.ipHash}, ${signal.browser}, ${scopeKind}::device_signal_scope) AS ok`,
        );
        return okOf(rows);
      },
      (fn) => poolFor(SIGN_IN_SCOPE).transaction(fn),
    );
  });
}

/** The request headers of the current Next request, or null outside one (a job, a script, a test). */
async function currentHeaders(): Promise<Headers | null> {
  if (testContext) return testContext.headers ?? null;
  try {
    return new Headers(await requestHeaders());
  } catch {
    return null;
  }
}

/**
 * The approvals and points-request services' capture: the caller's own in-shop signal (`approval` for the team
 * member who approved or routed, `request` for the customer), recorded under the caller's scope through
 * `device_signal_record` (which refuses any other user). Reads the request headers now; records after the response.
 */
export async function scheduleInShopSignal(
  scope: ShopScope | CustomerScope,
  source: "approval" | "request",
): Promise<void> {
  if (scope.userId === REVIEW_USER_ID) return;
  const headers = await currentHeaders();
  if (!headers) return;
  const ctx = testContext;
  const scopeKind = scope.kind === "shop" ? "team" : "customer";
  runAfter(() => {
    schedule(
      source,
      async (tx) => {
        const signal = deviceSignalFromHeaders(headers, {
          trusted: ctx?.trusted ?? env().TRUSTED_PROXY,
          ...(ctx?.fingerprint === undefined ? {} : { fingerprint: ctx.fingerprint }),
        });
        const rows = await tx.execute<{ ok: boolean | null }>(
          sql`SELECT public.device_signal_record(${scope.userId}::uuid, ${signal.fpHash}, ${signal.ipHash}, ${signal.browser}, ${scopeKind}::device_signal_scope, ${source}::device_signal_source) AS ok`,
        );
        return okOf(rows);
      },
      (fn) => transaction(scope, fn),
    );
  });
}

/**
 * Rule 4 (C-102, S2): how many device keys two accounts shared in the last 90 days (`FRAUD_LIMITS.deviceLookbackDays`,
 * fixed in the SQL), and how many of those were seen outside the shop (a sign-in on either side). Counts only (definer
 * `shared_device_signals`, moz_worker); a NULL IP hash never matches; the same user twice is 0.
 */
export async function sharedDeviceSignals(
  scope: SystemScope,
  userA: string,
  userB: string,
): Promise<{ shared: number; outsideShop: number }> {
  if (userA === userB) return { shared: 0, outsideShop: 0 };
  const rows = await poolFor(scope).execute<{ shared: number; outside_shop: number }>(
    sql`SELECT shared, outside_shop FROM public.shared_device_signals(${userA}::uuid, ${userB}::uuid)`,
  );
  return { shared: rows[0]?.shared ?? 0, outsideShop: rows[0]?.outside_shop ?? 0 };
}

/**
 * How many pairs of sessions of `userA` and `userB`, each active within the lookback, share both IP address and
 * user agent (the referral screen, P3-11). A session without either value never matches. One statement, run by
 * the worker's job under its system scope.
 */
export async function sharedDeviceSessions(
  scope: SystemScope,
  userA: string,
  userB: string,
): Promise<number> {
  if (userA === userB) return 0;
  const rows = await poolFor(scope).execute<{ n: number }>(
    sql`SELECT public.shared_device_sessions(${userA}::uuid, ${userB}::uuid) AS n`,
  );
  return rows[0]?.n ?? 0;
}

/** A device signal as the device sweep reads it (worker only; the hashes never leave the fraud jobs). */
export type SweptSignal = {
  id: string;
  userId: string;
  browser: string;
  fpHash: Buffer | null;
  ipHash: Buffer | null;
  scopeKind: "customer" | "team" | "admin";
  source: DeviceSignalSource;
  /** Postgres's own text of `first_seen_at` (the sweep's keyset keeps its microseconds). */
  firstSeenAt: string;
  /** The same instant as a Date (rule 6b counts the signal's own UK day, P4-C close). */
  seenAt: Date;
};

/**
 * The device sweep's next batch (P4-08 rules 6 and 6b, S8): signals first seen after the keyset `after`, oldest first
 * (index `device_signals_first_idx`), at most `limit`. Only signals first seen more than `settleMs` before the
 * database's own clock (P4-C close, code review MEDIUM 5): `first_seen_at` is its capture transaction's start
 * (`DEFAULT now()`), so a capture still open when the bookmark moves past its time would commit behind it and never be
 * read; captures are short, so waiting out the margin means every row is committed before the bookmark passes it.
 */
export async function newDeviceSignals(
  scope: SystemScope,
  after: { createdAt: string; id: string } | null,
  limit: number,
  settleMs: number,
): Promise<SweptSignal[]> {
  return withScope(scope, (q) =>
    q
      .select({
        id: deviceSignals.id,
        userId: deviceSignals.userId,
        browser: deviceSignals.browser,
        fpHash: deviceSignals.fpHash,
        ipHash: deviceSignals.ipHash,
        scopeKind: deviceSignals.scopeKind,
        source: deviceSignals.source,
        firstSeenAt: sql<string>`${deviceSignals.firstSeenAt}::text`,
        seenAt: deviceSignals.firstSeenAt,
      })
      .from(deviceSignals)
      .where(
        and(
          sql`${deviceSignals.firstSeenAt} < clock_timestamp() - make_interval(secs => ${settleMs / 1000})`,
          after
            ? sql`(${deviceSignals.firstSeenAt}, ${deviceSignals.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(deviceSignals.firstSeenAt), asc(deviceSignals.id))
      .limit(limit),
  );
}

/**
 * Rule 6 (S2): distinct customer accounts that signed in on one device key since `since` (definer
 * `device_accounts_seen`: a count; in-shop captures and NULL IP hashes never count).
 */
export async function deviceAccountsSeen(
  scope: SystemScope,
  key: { kind: "browser" | "fp"; browser: string; fpHash: Buffer | null; ipHash: Buffer },
  since: Date,
): Promise<number> {
  const rows = await poolFor(scope).execute<{ n: number | string }>(
    sql`SELECT public.device_accounts_seen(${key.kind}, ${key.browser}, ${key.fpHash}::bytea, ${key.ipHash}::bytea, ${since.toISOString()}::timestamptz) AS n`,
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Rule 6b: a user's device signals first seen in `[from, until)`, one UK day (index `device_signals_user_first_idx`).
 */
export async function signalsFirstSeenBetween(
  scope: SystemScope,
  userId: string,
  from: Date,
  until: Date,
): Promise<number> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ n: count() })
      .from(deviceSignals)
      .where(
        and(
          eq(deviceSignals.userId, userId),
          gte(deviceSignals.firstSeenAt, from),
          lt(deviceSignals.firstSeenAt, until),
        ),
      ),
  );
  return row?.n ?? 0;
}
