/**
 * `node cli/synthetic-check.mjs` (P5-12 step D; DECISIONS "P5-12 step D"): the synthetic checks. Every 10 minutes
 * `moz-synthetic@<env>.timer` runs `moz-deploy synthetic <env>`, which runs this in a one-off worker container; the
 * production deploy runs it once as its post-deploy smoke. It loads landing, sign-in and the dashboard login
 * anonymously, then Wallet and Offers with a 15-minute session of the sealed test account, through the PUBLIC URL
 * (Cloudflare, Tunnel, Caddy), and records `synthetic:check` or `synthetic:check-failed` (health.synthetic) plus one
 * audit row. The session is deleted at the end, whatever happened.
 *
 * Output: one line per page (path, verdict, status detail, time). Never a cookie, token, email, header value or body.
 * Locally: `pnpm tsx --conditions=react-server scripts/synthetic-check.ts --base http://localhost:3000` against
 * `pnpm start` (test and development only).
 */
import "./load-env";
import { isDirectRun } from "@/lib/is-direct-run";
import { bootOrExit, runBootChecks } from "@/server/boot";
import { setDbProcess } from "@/server/db/client";
import { env } from "@/server/env";
import {
  basicAuthHeader,
  judgePage,
  MAX_BODY_BYTES,
  PAGE_TIMEOUT_MS,
  type PageAnswer,
  type PageResult,
  resultLine,
  RETRY_DELAY_MS,
  SYNTHETIC_PAGES,
  type SyntheticPage,
  syntheticBase,
} from "./lib/synthetic-check";
import {
  countSyntheticSessions,
  deleteSyntheticSessions,
  mintSyntheticSession,
  recordSyntheticRun,
} from "./lib/synthetic-session";

export type Fetcher = (path: string, cookie: string | null) => Promise<PageAnswer>;

/** Reads at most `MAX_BODY_BYTES` of a body (a huge or endless answer can't hold the run). */
async function boundedText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BODY_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString("utf8");
}

/** The real fetcher: redirects are answers, not followed (L1); no client-address headers are sent. */
export function publicFetcher(base: string, basicAuth: string | null): Fetcher {
  return async (path, cookie) => {
    const res = await fetch(`${base}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      headers: {
        accept: "text/html",
        "user-agent": "moz-synthetic-check/1",
        ...(basicAuth ? { authorization: basicAuth } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
    return { status: res.status, headers: res.headers, body: await boundedText(res) };
  };
}

async function checkOnce(
  fetchPage: Fetcher,
  page: SyntheticPage,
  cookie: string | null,
): Promise<{ ok: boolean; detail: string }> {
  try {
    return judgePage(page, await fetchPage(page.path, page.signedIn ? cookie : null));
  } catch (err: unknown) {
    // The error's class only: a message could quote a URL or a header.
    return {
      ok: false,
      detail: `request failed (${err instanceof Error ? err.name : typeof err})`,
    };
  }
}

/** Every page, each retried once after a pause, in order. */
export async function checkPages(
  fetchPage: Fetcher,
  cookie: string | null,
  opts: { retryDelayMs?: number; pages?: readonly SyntheticPage[] } = {},
): Promise<PageResult[]> {
  const out: PageResult[] = [];
  for (const page of opts.pages ?? SYNTHETIC_PAGES) {
    const started = Date.now();
    let r = await checkOnce(fetchPage, page, cookie);
    if (!r.ok) {
      await new Promise((resolve) => setTimeout(resolve, opts.retryDelayMs ?? RETRY_DELAY_MS));
      r = await checkOnce(fetchPage, page, cookie);
    }
    out.push({ path: page.path, ...r, ms: Date.now() - started });
  }
  return out;
}

/**
 * One whole run: mint, check, delete, record. Returns whether every page passed. A refused account (the tamper
 * check) records a failed run without loading any page.
 */
export async function runSyntheticCheck(
  fetchPage: Fetcher,
  opts: { retryDelayMs?: number; write?: (line: string) => void } = {},
): Promise<boolean> {
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const started = Date.now();
  let results: PageResult[] = [];
  let refused = false;
  let ok = false;
  try {
    let cookie: string;
    try {
      const s = await mintSyntheticSession();
      cookie = `${s.cookieName}=${s.cookie}`;
    } catch (err: unknown) {
      refused = true;
      write(`synthetic check: ${err instanceof Error ? err.message : "session refused"}`);
      return false;
    }
    results = await checkPages(fetchPage, cookie, opts);
    for (const r of results) write(resultLine(r));
  } finally {
    await deleteSyntheticSessions();
    const left = await countSyntheticSessions();
    if (left > 0) write(`synthetic check: ${String(left)} session(s) left after clean-up`);
    const failed = results.filter((r) => !r.ok).length + (left > 0 ? 1 : 0);
    ok = !refused && results.length > 0 && failed === 0;
    await recordSyntheticRun({
      ok,
      checks: results.length,
      failed,
      refused,
      ms: Date.now() - started,
    });
  }
  return ok;
}

/** The CLI (`node cli/synthetic-check.mjs` in a one-off worker container). Exported for its unit test. */
export async function main(): Promise<void> {
  // Its own pools (P0-20, KI-272): Better Auth mints the session through the auth role, the account check,
  // heartbeat and audit row go through the system role. Neither web nor worker has both.
  setDbProcess("synthetic");
  // The role checks on its two pools, like every worker CLI (design check MEDIUM 2). On staging and production
  // they also open one short moz_app connection for the budget and marketplace reads; the run itself has no app pool.
  await bootOrExit(runBootChecks);
  const appEnv = process.env.APP_ENV;
  const at = process.argv.indexOf("--base");
  const base = syntheticBase(
    appEnv,
    env().APP_URL,
    at > 0 ? (process.argv[at + 1] ?? "") : undefined,
  );
  const auth = basicAuthHeader(appEnv, process.env.SYNTHETIC_BASIC_AUTH);
  const ok = await runSyntheticCheck(publicFetcher(base, auth));
  process.exit(ok ? 0 : 1);
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error("[synthetic] check failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
