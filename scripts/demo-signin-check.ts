/**
 * `node cli/demo-signin-check.mjs --url http://web-1:3000` (P0-15, C-38): proves on staging that the demo
 * owner's password alone returns the two-step challenge without a session, and that
 * `/api/auth/two-factor/enable` answers 401 to what that challenge hands out (no authenticator can be enrolled
 * or replaced with the password alone; SECURITY §5). `moz-deploy release staging` and the weekly
 * `moz-deploy seed-reset staging` run it from a worker container on the internal network, after the web
 * replicas are up. Locally: `pnpm demo:signin-check --url http://localhost:3000` against `pnpm start`.
 *
 * The result is also recorded for the health monitor (`demo:signin-check` or `demo:signin-check-failed`): a failed run
 * raises health.demo_signin, so a weekly reset nobody watches doesn't fail in the journal only.
 *
 * Output is one pass/fail line per step with HTTP statuses only: never the password, the email, a cookie or a
 * response body. The requests carry a TEST-NET-1 client address (192.0.2.10), so the staff-login limits and
 * logs file them apart from real traffic.
 */
import "./load-env";
import { isDirectRun } from "@/lib/is-direct-run";
import { setDbProcess } from "@/server/db/client";
import { demoCredentials, demoEmailBase } from "@/server/db/demo-seed";
import { assertSeedAllowed } from "@/server/db/seed";
import { env } from "@/server/env";
import { recordDemoSignInRun } from "@/server/jobs/demo-signin-run";
import { purposeKey } from "@/server/security/keys";

export type Send = (path: string, body: unknown, cookie?: string) => Promise<Response>;
export type StepResult = { step: string; ok: boolean; detail: string; ms: number };

/**
 * The first sign-in a new replica serves is slow (cold code, argon2 on a 0.4 CPU limit; over 10 s on a rebuilt host,
 * P5-12 step K). This proves what the answer is, not how fast it comes.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

export const resultLine = (r: StepResult): string =>
  `demo sign-in check: ${r.step}: ${r.ok ? "ok" : "FAILED"} (${r.detail}, ${(r.ms / 1000).toFixed(1)} s)`;

/** Internal targets only: a web replica on the Compose network, or this machine. */
export function checkUrl(url: string): boolean {
  return /^http:\/\/(web-[12]|localhost|127\.0\.0\.1):\d{2,5}$/.test(url);
}

const CHECK_IP = "192.0.2.10";

/** `name=value` of every cookie the response sets with a value (a cleared cookie is not handed back). */
function liveCookies(res: Response): string[] {
  return res.headers
    .getSetCookie()
    .filter((c) => !/;\s*max-age=0\b/i.test(c))
    .map((c) => c.split(";")[0]?.trim() ?? "")
    .filter((pair) => /^[^=]+=.+$/.test(pair));
}

async function twoFactorRedirect(res: Response): Promise<boolean> {
  try {
    const body = (await res.json()) as { twoFactorRedirect?: unknown };
    return body.twoFactorRedirect === true;
  } catch {
    return false;
  }
}

async function attempt(
  step: string,
  run: () => Promise<{ ok: boolean; detail: string }>,
): Promise<StepResult> {
  const start = performance.now();
  const ms = () => performance.now() - start;
  try {
    const result = await run();
    return { step, ...result, ms: ms() };
  } catch (err: unknown) {
    // The error's class only: a message could quote a URL, a header or a body.
    const name = err instanceof Error ? err.name : typeof err;
    return { step, ok: false, detail: `request failed (${name})`, ms: ms() };
  }
}

export async function checkDemoSignIn(
  send: Send,
  cred: { email: string; password: string },
): Promise<StepResult[]> {
  let cookie = "";
  const challenge = await attempt("password alone → two-step challenge, no session", async () => {
    const res = await send("/sign-in/email", { email: cred.email, password: cred.password });
    const cookies = liveCookies(res);
    const session = cookies.some((c) => /session_token=/.test(c));
    const redirect = res.status === 200 && (await twoFactorRedirect(res));
    cookie = cookies.filter((c) => !/session_token=/.test(c)).join("; ");
    const detail = [
      `status ${res.status}`,
      ...(redirect ? [] : ["no two-step redirect"]),
      ...(session ? ["session cookie set"] : []),
    ].join(", ");
    return { ok: redirect && !session, detail };
  });
  const enrol = await attempt("two-factor enable with the challenge → 401", async () => {
    const res = await send("/two-factor/enable", { password: cred.password }, cookie);
    return { ok: res.status === 401, detail: `status ${res.status}` };
  });
  return [challenge, enrol];
}

const RECORD_TIMEOUT_MS = 10_000;

/**
 * Runs the check and records how it ended, a throw included. The check's own result always stands: a write that fails
 * or hangs is one line with the error's name (a message could quote the database address).
 */
export async function recordedRun(
  run: () => Promise<boolean>,
  record: (r: { ok: boolean; ms: number }) => Promise<void>,
  opts: { write?: (line: string) => void; timeoutMs?: number } = {},
): Promise<boolean> {
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const start = performance.now();
  let ok = false;
  try {
    ok = await run();
    return ok;
  } finally {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        record({ ok, ms: performance.now() - start }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new DOMException("too slow", "TimeoutError"));
          }, opts.timeoutMs ?? RECORD_TIMEOUT_MS);
        }),
      ]);
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : typeof err;
      write(`demo sign-in check: result not recorded (${name})`);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function main(): Promise<void> {
  const appEnv = process.env.APP_ENV;
  assertSeedAllowed(appEnv);
  const at = process.argv.indexOf("--url");
  const base = at > 0 ? (process.argv[at + 1] ?? "") : "";
  if (!checkUrl(base)) {
    throw new Error("--url must be http://web-1:3000, http://web-2:3000 or a localhost URL");
  }
  // From here on it is a run, not a wrong call: whatever happens is recorded.
  setDbProcess("worker");
  const ok = await recordedRun(() => run(appEnv, base), recordDemoSignInRun);
  // The database pool would keep the process open.
  process.exit(ok ? 0 : 1);
}

async function run(appEnv: string | undefined, base: string): Promise<boolean> {
  const origin = new URL(env().APP_URL).origin;
  const owner = demoCredentials(
    purposeKey("demo-seed"),
    demoEmailBase(appEnv, env().DEMO_EMAIL_BASE),
  ).find((c) => c.key === "owner");
  if (!owner?.password) throw new Error("no demo owner account");
  const send: Send = (path, body, cookie) =>
    fetch(`${base}/api/auth${path}`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        origin,
        "content-type": "application/json",
        "cf-connecting-ip": CHECK_IP,
        "x-forwarded-for": CHECK_IP,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const results = await checkDemoSignIn(send, { email: owner.email, password: owner.password });
  for (const r of results) {
    process.stdout.write(`${resultLine(r)}\n`);
  }
  return results.every((r) => r.ok);
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error("[demo] sign-in check failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
