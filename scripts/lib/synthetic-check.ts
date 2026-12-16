/**
 * The synthetic checks' rules (P5-12 step D; DECISIONS "P5-12 step D"; security design check L1, L2). Pure: the
 * pages, what a passing answer looks like, and which base URL is acceptable. The runner is
 * `scripts/synthetic-check.ts`; the session for the signed-in pages comes from `scripts/lib/synthetic-session.ts`.
 */

export type SyntheticPage = {
  path: string;
  /** Loaded with the synthetic account's session cookie. */
  signedIn: boolean;
  /** The page's `<title>` (the root layout's template "%s · Moz Rewards"), so a 200 error shell fails. */
  title: RegExp;
};

/** TESTING §10 / the P5-12 brief: landing, sign-in, dashboard login, wallet with the test account, offers feed. */
export const SYNTHETIC_PAGES: readonly SyntheticPage[] = [
  { path: "/", signedIn: false, title: /<title>[^<]*Moz Rewards<\/title>/ },
  { path: "/sign-in", signedIn: false, title: /<title>Sign in · Moz Rewards<\/title>/ },
  { path: "/staff/sign-in", signedIn: false, title: /<title>Staff sign in · Moz Rewards<\/title>/ },
  { path: "/wallet", signedIn: true, title: /<title>Wallet · Moz Rewards<\/title>/ },
  { path: "/offers", signedIn: true, title: /<title>Offers · Moz Rewards<\/title>/ },
];

/** Bodies are read up to this many bytes; a page's title is in its first few KB. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const PAGE_TIMEOUT_MS = 15_000;
export const RETRY_DELAY_MS = 5_000;

/** What the runner saw: status, the headers the rules read, and the start of the body. */
export type PageAnswer = {
  status: number;
  headers: Headers;
  body: string;
};

export type PageResult = { path: string; ok: boolean; detail: string; ms: number };

/**
 * Whether one answer passes: 200 (never a redirect: a signed-in page that sends us to sign-in failed), HTML with the
 * page's title, never a Cloudflare cache HIT, never shared-cacheable when signed in, and no session cookie handed
 * to an anonymous visitor. The detail names the first problem only, never a header value or the body.
 */
export function judgePage(page: SyntheticPage, a: PageAnswer): { ok: boolean; detail: string } {
  if (a.status !== 200) {
    const to = a.headers.get("location");
    const where = to && /^\/|^https?:\/\//.test(to) ? ` to ${safePath(to)}` : "";
    return { ok: false, detail: `status ${String(a.status)}${where}` };
  }
  if (!/^text\/html\b/i.test(a.headers.get("content-type") ?? "")) {
    return { ok: false, detail: "not HTML" };
  }
  if ((a.headers.get("cf-cache-status") ?? "").toUpperCase() === "HIT") {
    return { ok: false, detail: "served from Cloudflare's cache" };
  }
  const cache = (a.headers.get("cache-control") ?? "").toLowerCase();
  if (page.signedIn && !/\b(private|no-store)\b/.test(cache)) {
    return { ok: false, detail: "signed-in page is cacheable" };
  }
  if (!page.signedIn && a.headers.getSetCookie().some((c) => /session_token=[^;]/i.test(c))) {
    return { ok: false, detail: "anonymous visit got a session cookie" };
  }
  if (!page.title.test(a.body)) return { ok: false, detail: "page title missing" };
  return { ok: true, detail: "status 200" };
}

/** A redirect target's path only (no host, query or fragment), for the log line. */
function safePath(location: string): string {
  try {
    return new URL(location, "https://x.invalid").pathname.slice(0, 80);
  } catch {
    return "?";
  }
}

/**
 * The base URL the checks run against (L1: the session cookie must only ever go to our own public origin).
 * Staging and production: exactly the app's `APP_URL` origin, https. Local and test: `--base` may name a
 * localhost server (the E2E build); anywhere else it is refused.
 */
export function syntheticBase(
  appEnv: string | undefined,
  appUrl: string,
  override: string | undefined,
): string {
  const deployed = appEnv === "production" || appEnv === "staging";
  if (override !== undefined) {
    if (deployed) throw new Error("--base is for local and test runs only");
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}$/.test(override)) {
      throw new Error("--base must be a localhost URL");
    }
    return override;
  }
  const url = new URL(appUrl);
  if (deployed && url.protocol !== "https:") throw new Error("APP_URL must be https");
  return url.origin;
}

/**
 * Staging's Caddy basic auth for the checks' own user (design check M3): `user:password` from the one-off run's
 * environment, never on production.
 */
export function basicAuthHeader(
  appEnv: string | undefined,
  value: string | undefined,
): string | null {
  if (!value) return null;
  if (appEnv === "production") throw new Error("SYNTHETIC_BASIC_AUTH is never set on production");
  if (!/^[A-Za-z0-9._-]{1,64}:[^\s]{16,200}$/.test(value)) {
    throw new Error("SYNTHETIC_BASIC_AUTH must be user:password");
  }
  return `Basic ${Buffer.from(value, "utf8").toString("base64")}`;
}

/** One log line per page: path, verdict, status detail and time. Never a cookie, header value or body. */
export const resultLine = (r: PageResult): string =>
  `synthetic check: ${r.path}: ${r.ok ? "ok" : "FAILED"} (${r.detail}, ${String(r.ms)} ms)`;
