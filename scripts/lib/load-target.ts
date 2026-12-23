/**
 * The target guard of every P5-11 load tool (scripts/load-profile.ts, scripts/load-restart.ts; docs/plans/p5-11.md).
 * Pure except for {@link probeMaintenance}. A load run may only reach:
 *  - this machine (localhost, 127.0.0.1, ::1); or
 *  - production, when all of these hold: `--allow-production`, `--target-host` naming exactly that host, https, and
 *    the maintenance page up (so no customer is on the site).
 * Staging is always refused: shop owners use it every day (CLAUDE.md "Staging stays unbroken" (6)). There is no flag
 * for it; the day that rule changes, this file changes with it. Any other host is not ours and is refused too.
 */
export type TargetKind = "local" | "production" | "staging" | "unknown";

export type KnownHosts = { production: string; staging: string };

export type TargetFlags = { allowProduction: boolean; targetHost: string | null };

/** `up`: our maintenance page answered; `down`: something else did; `unread`: no answer. */
export type Maintenance = "up" | "down" | "unread";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `APP_HOST` from a committed infra/deploy/<env>.env. */
export function appHost(envFile: string): string {
  const host = /^APP_HOST=([a-z0-9.-]+)$/m.exec(envFile)?.[1];
  if (!host) throw new Error("APP_HOST not found in the deploy env file");
  return host;
}

/** The host a URL really reaches (`http://localhost@evil.example` is evil.example); throws on anything odd. */
export function targetHostOf(baseUrl: string): { host: string; protocol: string } {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("BASE_URL is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("BASE_URL must be http or https");
  if (url.username || url.password) throw new Error("BASE_URL must not carry a user or password");
  if (url.pathname !== "/" || url.search || url.hash)
    throw new Error("BASE_URL must be an origin only (no path or query)");
  return { host: url.hostname.replace(/\.$/, ""), protocol: url.protocol };
}

export function classifyHost(host: string, known: KnownHosts): TargetKind {
  if (LOCAL.has(host)) return "local";
  if (host === known.staging || host.endsWith(`.${known.staging}`)) return "staging";
  // Any name of ours that says staging (cdn-staging.…), whatever its place in the zone.
  // The domain both are on: production is a subdomain too.
  const domain = known.staging.slice(known.staging.indexOf("."));
  if (host.endsWith(domain) && host.includes("staging")) return "staging";
  if (host === known.production) return "production";
  return "unknown";
}

/** Why this target must not be loaded, or null. `maintenance` is read only when the target is production. */
export function targetRefusal(
  target: { host: string; protocol: string },
  known: KnownHosts,
  flags: TargetFlags,
  maintenance: Maintenance | null,
): string | null {
  const kind = classifyHost(target.host, known);
  if (kind === "local") return null;
  if (kind === "staging")
    return "staging is never a load target: shop owners use it every day (CLAUDE.md, Staging stays unbroken (6))";
  if (kind === "unknown") return `${target.host} is neither this machine nor production`;
  if (!flags.allowProduction) return "production needs --allow-production";
  if (flags.targetHost !== target.host)
    return `production needs --target-host ${target.host} (exactly)`;
  if (target.protocol !== "https:") return "production needs https";
  if (maintenance !== "up")
    return maintenance === "down"
      ? "production is not behind the maintenance page: customers may be on it"
      : "could not read production's maintenance page";
  return null;
}

/**
 * Ours only: status 503, the page's title and its `Retry-After: 3600` (infra/caddy/Caddyfile.production). A plain 503
 * from an overloaded app or from Cloudflare is not the maintenance page.
 */
export function maintenanceFrom(
  status: number,
  retryAfter: string | null,
  body: string,
): Maintenance {
  return status === 503 &&
    retryAfter === "3600" &&
    body.includes("<title>Moz Rewards — coming soon</title>")
    ? "up"
    : "down";
}

export async function probeMaintenance(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<Maintenance> {
  try {
    const res = await fetcher(`${baseUrl}/`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return maintenanceFrom(res.status, res.headers.get("retry-after"), await res.text());
  } catch {
    return "unread";
  }
}

/** The guard as the tools call it: probes the maintenance page only for a target that is otherwise allowed. */
export async function checkTarget(
  baseUrl: string,
  known: KnownHosts,
  flags: TargetFlags,
  probe: (baseUrl: string) => Promise<Maintenance> = probeMaintenance,
): Promise<string | null> {
  let target: { host: string; protocol: string };
  try {
    target = targetHostOf(baseUrl);
  } catch (err) {
    return (err as Error).message;
  }
  const early = targetRefusal(target, known, flags, "up");
  if (early !== null || classifyHost(target.host, known) === "local") return early;
  return targetRefusal(target, known, flags, await probe(baseUrl));
}

/** Removes the guard's own flags from `argv`; the rest is the tool's. */
export function takeTargetFlags(argv: readonly string[]): {
  flags: TargetFlags;
  rest: string[];
} {
  const flags: TargetFlags = { allowProduction: false, targetHost: null };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--allow-production") flags.allowProduction = true;
    else if (arg === "--target-host") {
      flags.targetHost = argv[i + 1] ?? null;
      i += 1;
    } else rest.push(arg);
  }
  return { flags, rest };
}

/**
 * For a local target: why this session file isn't a local one's, or null. Staging and production name their session
 * cookie `__Host-…` (src/server/auth/cookies.ts), a plain-http local app never does, so such a file with a localhost
 * target means a tunnel to a real environment.
 */
export function tunnelProblem(tokensJson: string): string | null {
  let name: unknown;
  try {
    name = (JSON.parse(tokensJson) as { cookieName?: unknown }).cookieName;
  } catch {
    return "the token file is not JSON";
  }
  if (typeof name !== "string") return "the token file has no cookieName";
  return name.startsWith("__")
    ? "these sessions belong to a real environment, but the target is this machine (a tunnel?)"
    : null;
}
