import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBash } from "../../scripts/lib/find-bash";

/**
 * P0-15 C1b item 8: the staging origin lock's TLS wall, with the real Caddyfile.staging + common.caddy in the
 * pinned Caddy image. A test CA stands in for Cloudflare's origin-pull CA (the client side of Authenticated
 * Origin Pulls) and another for the Origin CA (the server side). Caddy must refuse a client without a
 * certificate, or with one from another CA, and TLS 1.1; with the right client certificate, SNI and Host decide:
 * Host ≠ SNI → 421, another name → 404, the app's name → the app (echo upstream). DR-02 (T-23, human 17 Dec 2026):
 * staging has no basic auth while it is the client demo environment, so every app path reaches the app, and only
 * the three health URLs pass a Bearer token on; every other Authorization header is stripped. The host firewall (moz-origin-firewall) is tested separately.
 *
 * P5-12 step F: the second listener, plain HTTP on 80 for the Tunnel (`cloudflared` on the internal `edge` network),
 * must do exactly what the 443 does (R9), and no X-Forwarded-Host a client sends may reach the app on either, nor
 * through Caddyfile.production, which runs here too (R1).
 */
const root = path.resolve(import.meta.dirname, "..", "..");
// The Caddy the stacks run: the base of infra/caddy/Dockerfile.
const CADDY =
  /^FROM (\S+)$/m.exec(readFileSync(path.join(root, "infra/caddy/Dockerfile"), "utf8"))?.[1] ?? "";
const NAME = `moz-caddy-mtls-${String(process.pid)}`;
const PROD = `${NAME}-prod`;
// An echo upstream answering for web-1/web-2: its body shows the Authorization header the app would receive.
const NET = `${NAME}-net`;
const UP = `${NAME}-up`;
const APP = "app.test";
const USER = "moz";
const PASSWORD = "caddy-mtls-test-password";
// P5-12 step D (design check M3): the synthetic checks' own login (user `synthetic`, hash from moz-deploy).
const SYNTHETIC_PASSWORD = "synthetic-check-test-password-0123";
const bash = findBash();

let dir = "";
let port = 0;
/** The Tunnel listeners (port 80): staging's and production's. */
let tunnelPort = 0;
let productionPort = 0;
const file = (name: string): string => readFileSync(path.join(dir, name), "utf8");

function docker(args: string[], input?: string): string {
  const r = spawnSync("docker", args, { input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker ${args[0] ?? ""} failed: ${r.stderr.slice(0, 600)}`);
  return r.stdout.trim();
}

/**
 * KI-347: under a full gate run the test Caddy's ports were refused for the whole file. Wait until each
 * port takes a TCP connection; if it never does, fail with the container's state and log so the cause shows.
 */
async function listening(container: string, hostPort: number): Promise<void> {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: "127.0.0.1", port: hostPort }, () => {
        s.destroy();
        resolve(true);
      });
      s.on("error", () => {
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  const state = spawnSync("docker", ["inspect", "-f", "{{.State.Status}} exit={{.State.ExitCode}}", container], { encoding: "utf8" }); // prettier-ignore
  const logs = spawnSync("docker", ["logs", "--tail", "40", container], { encoding: "utf8" });
  throw new Error(
    `${container} never listened on 127.0.0.1:${String(hostPort)} (${state.stdout.trim()}):\n${(logs.stdout + logs.stderr).slice(-3000)}`,
  );
}

beforeAll(() => {
  // Certificates with OpenSSL (Git for Windows' bash on Windows; cygpath gives Node a native path there).
  const made = spawnSync(
    bash,
    [
      "-c",
      String.raw`set -euo pipefail
export MSYS_NO_PATHCONV=1
d=$(mktemp -d); cd "$d"
ca() { openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -days 30 -subj "/CN=$1" -keyout "$1.key" -out "$1.crt" 2>/dev/null; }
# leaf <name> <ca> <ext line>
leaf() {
  openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:P-256 -subj "/CN=$1" -keyout "$1.key" -out "$1.csr" 2>/dev/null
  printf '%s\n' "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA "$2.crt" -CAkey "$2.key" -CAcreateserial -days 30 -extfile "$1.ext" -out "$1.crt" 2>/dev/null
}
ca origin-ca
ca pull-ca
ca other-ca
leaf origin origin-ca "subjectAltName=DNS:${APP},DNS:other.test"
leaf client pull-ca "extendedKeyUsage=clientAuth"
leaf stranger other-ca "extendedKeyUsage=clientAuth"
mkdir tls logs up
cp origin.crt origin.key tls/
printf '%s\n' ':3000 {' '	respond "auth=[{header.Authorization}] uri=[{uri}] xfh=[{header.X-Forwarded-Host}] rid=[{header.X-Request-Id}]" 200' '}' > up/Caddyfile
if command -v cygpath >/dev/null; then cygpath -m "$d"; else echo "$d"; fi`,
    ],
    { encoding: "utf8" },
  );
  if (made.status !== 0) throw new Error(`certificates: ${made.stderr}`);
  dir = made.stdout.trim();

  const hash = docker(
    ["run", "--rm", "-i", "--network", "none", CADDY, "caddy", "hash-password"],
    `${PASSWORD}\n`,
  );
  const syntheticHash = docker(
    ["run", "--rm", "-i", "--network", "none", CADDY, "caddy", "hash-password"],
    SYNTHETIC_PASSWORD,
  );
  docker(["network", "create", NET]);
  docker(["create", "--name", UP, "--network", NET, "--network-alias", "web-1", "--network-alias", "web-2", CADDY, "caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]); // prettier-ignore
  docker(["cp", path.join(dir, "up", "Caddyfile"), `${UP}:/etc/caddy/Caddyfile`]);
  docker(["start", UP]);
  // Files go in with `docker cp` (no bind mounts: paths differ on Windows); same paths as infra/compose.
  docker([
    "create",
    "--name",
    NAME,
    "--network",
    NET,
    "-p",
    "127.0.0.1::443",
    "-p",
    "127.0.0.1::80",
    "-e",
    `APP_HOST=${APP}`,
    "-e",
    `BASIC_AUTH_USER=${USER}`,
    "-e",
    `BASIC_AUTH_HASH=${hash}`,
    "-e",
    `SYNTHETIC_AUTH_HASH=${syntheticHash}`,
    CADDY,
    "caddy",
    "run",
    "--config",
    "/etc/caddy/Caddyfile",
    "--adapter",
    "caddyfile",
  ]);
  const cp = (src: string, dest: string): string => docker(["cp", src, `${NAME}:${dest}`]);
  cp(path.join(root, "infra/caddy/Caddyfile.staging"), "/etc/caddy/Caddyfile");
  // The real snippets, with a 1 MiB roll instead of 50 so a test can see the shared log roll.
  const common = readFileSync(path.join(root, "infra/caddy/common.caddy"), "utf8");
  if (!common.includes("roll_size 50MiB"))
    throw new Error("common.caddy: roll_size 50MiB not found");
  writeFileSync(
    path.join(dir, "common.caddy"),
    common.replace("roll_size 50MiB", "roll_size 1MiB"),
  );
  cp(path.join(dir, "common.caddy"), "/etc/caddy/common.caddy");
  cp(path.join(dir, "pull-ca.crt"), "/etc/caddy/cloudflare-origin-pull-ca.pem");
  // Directories copy in whole (created in the container): origin.crt + origin.key, and an empty log dir.
  cp(path.join(dir, "tls"), "/etc/caddy/tls");
  cp(path.join(dir, "logs"), "/var/log/caddy");
  docker(["start", NAME]);
  port = Number(docker(["port", NAME, "443/tcp"]).split(":").pop());
  tunnelPort = Number(docker(["port", NAME, "80/tcp"]).split(":").pop());
  docker(["create", "--name", PROD, "--network", NET, "-p", "127.0.0.1::80", "-e", `APP_HOST=${APP}`, "-e", "UMAMI_HOST=stats.test", "-e", "MAINTENANCE=off", CADDY, "caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]); // prettier-ignore
  docker([
    "cp",
    path.join(root, "infra/caddy/Caddyfile.production"),
    `${PROD}:/etc/caddy/Caddyfile`,
  ]);
  docker(["cp", path.join(root, "infra/caddy/common.caddy"), `${PROD}:/etc/caddy/common.caddy`]);
  docker(["cp", path.join(dir, "logs"), `${PROD}:/var/log/caddy`]);
  docker(["start", PROD]);
  productionPort = Number(docker(["port", PROD, "80/tcp"]).split(":").pop());
}, 120_000);

beforeAll(async () => {
  await listening(NAME, port);
  await listening(NAME, tunnelPort);
  await listening(PROD, productionPort);
}, 200_000);

afterAll(() => {
  spawnSync("docker", ["rm", "-f", NAME, PROD, UP]);
  spawnSync("docker", ["network", "rm", NET]);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** What the echo upstream answers: the Authorization header and URI the app got, and Caddy's request id. */
const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const echoed = (auth: string, uri: string): unknown =>
  expect.stringMatching(
    new RegExp(
      String.raw`^auth=\[${esc(auth)}\] uri=\[${esc(uri)}\] xfh=\[${esc(APP)}\] rid=\[[0-9a-f-]{36}\]$`,
    ),
  );
/** The app got the request with no Authorization header at all (whatever URI Caddy passed on). */
const strippedAuth: unknown = expect.stringMatching(
  /^auth=\[\] uri=\[.*\] xfh=\[app\.test\] rid=\[[0-9a-f-]{36}\]$/,
);
/** DR-02: what a client sends that must never reach the app outside the health URLs. */
const CREDENTIALS: (string | string[] | undefined)[] = [
  undefined,
  `Basic ${btoa(`${USER}:${PASSWORD}`)}`,
  `Basic ${btoa(`synthetic:${SYNTHETIC_PASSWORD}`)}`,
  "Bearer health-token-x",
  ["Bearer health-token-x", `Basic ${btoa(`${USER}:${PASSWORD}`)}`],
];

type Outcome = { status: number; body?: string } | { error: string };
type Opts = {
  sni: string;
  host?: string;
  client?: "client" | "stranger" | null;
  auth?: boolean;
  path?: string;
  method?: string;
  /** `user:password` for basic auth (the synthetic checks' own login), instead of the developers'. */
  basic?: string;
  /** A raw Authorization header (e.g. a Bearer token), instead of the basic-auth password. */
  authorization?: string | string[];
};

/** One HTTPS request with explicit SNI, Host and client certificate; resolves with the status or the error. */
function request(o: Opts, attempt = 0): Promise<Outcome> {
  const client = o.client === undefined ? "client" : o.client;
  return new Promise((resolve) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port,
        path: o.path ?? "/",
        method: o.method ?? "GET",
        servername: o.sni,
        ca: file("origin-ca.crt"),
        checkServerIdentity: () => undefined,
        headers: {
          Host: o.host ?? o.sni,
          ...(o.auth ? { Authorization: `Basic ${btoa(`${USER}:${PASSWORD}`)}` } : {}),
          ...(o.basic ? { Authorization: `Basic ${btoa(o.basic)}` } : {}),
          ...(o.authorization ? { Authorization: o.authorization } : {}),
        },
        ...(client ? { cert: file(`${client}.crt`), key: file(`${client}.key`) } : {}),
        agent: false,
        timeout: 10_000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => {
          resolve(res.statusCode === 200 ? { status: 200, body } : { status: res.statusCode ?? 0 });
        });
      },
    );
    req.on("error", (err: NodeJS.ErrnoException) => {
      // Caddy may still be starting after the restart.
      if (err.code === "ECONNREFUSED" || err.code === "ECONNRESET") {
        if (attempt < 20) {
          setTimeout(() => {
            void request(o, attempt + 1).then(resolve);
          }, 250);
          return;
        }
      }
      resolve({ error: err.code ?? err.message });
    });
    req.end();
  });
}

describe("[P0-15] staging Caddy: Cloudflare-only TLS (origin-pull client certificate, SNI = Host)", () => {
  it("[DR-02] with the origin-pull certificate, the app's name reaches the app without a login (T-23)", async () => {
    expect(await request({ sni: APP })).toEqual({ status: 200, body: echoed("", "/") });
  }, 30_000);

  it("[DR-02] the developers' and the synthetic checks' old logins still reach the app, which never sees them", async () => {
    expect(await request({ sni: APP, auth: true })).toEqual({ status: 200, body: echoed("", "/") });
    expect(await request({ sni: APP, basic: `synthetic:${SYNTHETIC_PASSWORD}` })).toEqual({
      status: 200,
      body: echoed("", "/"),
    });
    expect(await request({ sni: APP, basic: `synthetic:${PASSWORD}` })).toEqual({
      status: 200,
      body: echoed("", "/"),
    });
  }, 30_000);

  // 1a (human, 16 Nov): UptimeRobot checks the status-only health URLs without the staging password (production
  // serves them publicly too). Exactly these three raw URIs pass a Bearer token on; near misses are ordinary app paths (DR-02).
  // The app gets the exact path, Caddy's request id (C-23) and Authorization only as one well-formed Bearer token.
  it.each(["/api/health/live", "/api/health/ready", "/api/health/worker"])(
    "[P0-15] %s reaches the app without the staging password; only a Bearer token is passed on",
    async (p) => {
      expect(await request({ sni: APP, path: p })).toEqual({ status: 200, body: echoed("", p) });
      expect(await request({ sni: APP, path: p, authorization: "Bearer health-token-x" })).toEqual({
        status: 200,
        body: echoed("Bearer health-token-x", p),
      });
      for (const authorization of [
        `Basic ${btoa(`${USER}:${PASSWORD}`)}`,
        "basic abc",
        "BASIC abc",
        "Digest abc",
        "Bearer two words",
        "Bearer a, Basic abc",
        ["Bearer health-token-x", `Basic ${btoa(`${USER}:${PASSWORD}`)}`],
      ])
        expect(await request({ sni: APP, path: p, authorization })).toEqual({
          status: 200,
          body: echoed("", p),
        });
    },
    30_000,
  );

  it.each([
    "/api/health",
    "/api/health/",
    "/api/health/ready2",
    "/api/health/ready/x",
    "/api/health/ready%2F..%2F..%2Fadmin",
    "/api/healthz",
    "/api/health/../../admin",
    // Paths that only become a health path once decoded, cleaned, lowercased or merged (security review, 16 Nov).
    "/admin/a%2F..%2F..%2F..%2Fapi%2Fhealth%2Fready",
    "/x%2F..%2Fapi/health/ready",
    "/x/../api/health/ready",
    "/API/HEALTH/LIVE",
    "/api/Health/ready",
    "/api//health/live",
    "/api/health/ready?x=1",
    "/api/health/ready;x",
    "/api/health/%72eady",
  ])(
    "[DR-02] %s is an ordinary app path: no Bearer token or password reaches the app",
    async (p) => {
      for (const authorization of CREDENTIALS)
        expect(
          await request({ sni: APP, path: p, ...(authorization ? { authorization } : {}) }),
        ).toEqual({ status: 200, body: strippedAuth });
    },
    30_000,
  );

  // fu-B-pwa-staging (DECISIONS 13 Dec): Chrome fetches the web app manifest and its icons without credentials, so
  // staging is installable only if these exact files skip basic auth (GET/HEAD). The app never sees a password.
  // P5-02: the maskable icons and screenshots too, and `/offline`, which the worker fetches without credentials.
  const PWA = [
    "/manifest.webmanifest",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/maskable-192.png",
    "/icons/maskable-512.png",
    "/screenshots/wallet-narrow.png",
    "/screenshots/vault-narrow.png",
    "/screenshots/wallet-wide.png",
    // P5-14: the push notification's status bar picture.
    "/icons/badge-96.png",
    "/offline",
    "/sw.js",
    // P5-04: our Android app's asset links, read by Chrome and Google without credentials.
    "/.well-known/assetlinks.json",
  ];
  it.each(PWA)(
    "[P0-15] %s (PWA install file) reaches the app without the staging password; credentials are never passed on",
    async (p) => {
      expect(await request({ sni: APP, path: p })).toEqual({ status: 200, body: echoed("", p) });
      expect(await request({ sni: APP, path: p, method: "HEAD" })).toEqual({
        status: 200,
        body: "",
      });
      for (const authorization of [
        `Basic ${btoa(`${USER}:${PASSWORD}`)}`,
        "Bearer health-token-x",
        ["Bearer health-token-x", `Basic ${btoa(`${USER}:${PASSWORD}`)}`],
      ])
        expect(await request({ sni: APP, path: p, authorization })).toEqual({
          status: 200,
          body: echoed("", p),
        });
    },
    30_000,
  );

  it.each([
    "/sw.js?v=1",
    "/SW.js",
    "/sw.js/",
    "//sw.js",
    "/icons/./icon-192.png",
    "/icons/icon-192.png%2F..%2F..%2Fadmin",
    "/icons/icon-1024.png",
    "/manifest.json",
    "/icons/",
    "/screenshots/",
    "/screenshots/wallet-narrow.png?x=1",
    "/offline/",
    "/offline?x=1",
    "/offline/wallet",
    "/x/../sw.js",
    "/%73w.js",
    "/.well-known/",
    "/.well-known/security.txt",
    "/.well-known/assetlinks.json/",
    "/.well-known/assetlinks.json?x=1",
  ])(
    "[DR-02] %s (near a PWA install file) is an ordinary app path: no credentials reach the app",
    async (p) => {
      for (const authorization of CREDENTIALS)
        expect(
          await request({ sni: APP, path: p, ...(authorization ? { authorization } : {}) }),
        ).toEqual({ status: 200, body: strippedAuth });
    },
    30_000,
  );

  it.each(["POST", "PUT", "DELETE", "OPTIONS"])(
    "[DR-02] %s /sw.js reaches the app without credentials (the app answers it, not Caddy)",
    async (method) => {
      expect(
        await request({ sni: APP, path: "/sw.js", method, authorization: "Bearer health-token-x" }),
      ).toEqual({ status: 200, body: strippedAuth });
    },
  );

  it("[P0-15] a Host that differs from the TLS server name is refused (421)", async () => {
    expect(await request({ sni: APP, host: "other.test" })).toEqual({ status: 421 });
  });

  it("[P0-15] any other name gets a 404, never the app", async () => {
    expect(await request({ sni: "other.test" })).toEqual({ status: 404 });
  });

  it.each([
    ["no client certificate", null],
    ["a client certificate from another CA", "stranger"],
  ] as const)("[P0-15] %s: no HTTP answer at all", async (_label, client) => {
    const outcome = await request({ sni: APP, client });
    expect(outcome).not.toHaveProperty("status");
  });

  it("[P0-15] TLS 1.1 is refused (TLS 1.2 and 1.3 only)", async () => {
    const outcome = await new Promise<string>((resolve) => {
      const socket = tls.connect({
        host: "127.0.0.1",
        port,
        servername: APP,
        minVersion: "TLSv1.1",
        maxVersion: "TLSv1.1",
        // Let the client offer TLS 1.1, so a failure is the server's refusal.
        ciphers: "DEFAULT@SECLEVEL=0",
        cert: file("client.crt"),
        key: file("client.key"),
        rejectUnauthorized: false,
      });
      socket.on("secureConnect", () => {
        socket.destroy();
        resolve("connected");
      });
      socket.on("error", (err: NodeJS.ErrnoException) => {
        resolve(err.code ?? err.message);
      });
    });
    expect(outcome).not.toBe("connected");
  });
});

type Answer = { status: number; headers: http.IncomingHttpHeaders; body: string };
type Ask = {
  path?: string;
  method?: string;
  host?: string;
  headers?: Record<string, string | string[]>;
};
/** One request to a listener: the published 443 (Cloudflare's client certificate) or a Tunnel listener's port. */
function ask(to: "443" | number, o: Ask = {}, attempt = 0): Promise<Answer> {
  const host = o.host ?? APP;
  const options = {
    host: "127.0.0.1",
    path: o.path ?? "/",
    method: o.method ?? "GET",
    headers: { Host: host, ...o.headers },
    agent: false as const,
    timeout: 10_000,
  };
  return new Promise((resolve, reject) => {
    const answer = (res: http.IncomingMessage): void => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    };
    const req =
      to === "443"
        ? https.request(
            {
              ...options,
              port,
              servername: host,
              ca: file("origin-ca.crt"),
              checkServerIdentity: () => undefined,
              cert: file("client.crt"),
              key: file("client.key"),
            },
            answer,
          )
        : http.request({ ...options, port: to }, answer);
    req.on("error", (err: NodeJS.ErrnoException) => {
      // Caddy may still be starting.
      if ((err.code === "ECONNREFUSED" || err.code === "ECONNRESET") && attempt < 20)
        setTimeout(() => {
          ask(to, o, attempt + 1).then(resolve, reject);
        }, 250);
      else reject(err);
    });
    req.end();
  });
}

describe("[P5-12] Caddy behind the Tunnel (step F): the plain HTTP listener", () => {
  /** What must be equal on both listeners: everything but the clock and the per-request id. */
  const comparable = (a: Answer): unknown => {
    const headers = Object.entries(a.headers).filter(([name]) => name !== "date");
    return { ...a, headers, body: a.body.replace(/rid=\[[0-9a-f-]{36}\]/, "rid=[id]") };
  };

  it.each<[string, Ask, number]>([
    ["a health URL", { path: "/api/health/ready" }, 200],
    [
      "a health URL with its token",
      { path: "/api/health/live", headers: { Authorization: "Bearer health-token-x" } },
      200,
    ],
    ["a PWA install file", { path: "/manifest.webmanifest" }, 200],
    ["the app", { path: "/wallet?x=1" }, 200],
    ["a POST to the app", { path: "/sign-in", method: "POST" }, 200],
    ["Umami's paths", { path: "/u/" }, 404],
    ["the tracker script", { path: "/u/script.js" }, 404],
    ["another host", { host: "other.test" }, 404],
    ["another host's health URL", { host: "other.test", path: "/api/health/ready" }, 404],
  ])(
    "[P5-12] %s: the same status, headers and forwarded request as on 443 (R9)",
    async (_label, what, status) => {
      const [direct, tunnel] = [await ask("443", what), await ask(tunnelPort, what)];
      expect(tunnel.status).toBe(status);
      expect(comparable(tunnel)).toEqual(comparable(direct));
      if (status !== 200) return;
      expect(tunnel.headers.server).toBeUndefined();
      expect(tunnel.headers["x-robots-tag"]).toBe("noindex, nofollow");
    },
    30_000,
  );

  it.each([
    ["staging's 443", (): "443" | number => "443"],
    ["staging's Tunnel listener", (): "443" | number => tunnelPort],
    ["production's Tunnel listener", (): "443" | number => productionPort],
  ])(
    "[P5-12] %s: a client's X-Forwarded-Host and X-Request-Id never reach the app (R1, C-23)",
    async (_label, to) => {
      for (const forged of ["evil.example", ["evil.example", APP]]) {
        const { status, body } = await ask(to(), {
          path: "/sign-in",
          method: "POST",
          headers: { "X-Forwarded-Host": forged, "X-Request-Id": "chosen-by-client" },
        });
        expect(status).toBe(200);
        expect(body).toContain(`xfh=[${APP}]`);
        expect(body).toMatch(/rid=\[[0-9a-f-]{36}\]$/);
      }
    },
    30_000,
  );

  it("[P5-12] the Tunnel listener strips credentials outside the health URLs (T-23), like 443", async () => {
    for (const authorization of CREDENTIALS) {
      const headers = authorization ? { Authorization: authorization } : {};
      expect((await ask(tunnelPort, { path: "/wallet", headers })).body).toEqual(strippedAuth);
    }
  });

  it("[P5-12] moz-deploy's probe of the Tunnel's listener passes on the app's host and fails on another (R4)", () => {
    const deploy = readFileSync(path.join(root, "infra/host/moz-deploy"), "utf8");
    const probe = /docker exec "\$id" (wget .*?) 2>\/dev\/null/.exec(deploy)?.[1] ?? "exit 9";
    const exit = (host: string): number | null =>
      spawnSync("docker", ["exec", "-e", `host=${host}`, NAME, "sh", "-c", probe]).status;
    expect(exit(APP)).toBe(0);
    expect(exit("other.test")).toBe(1);
  });

  it("[P5-12] both listeners write one access log, and it still rolls (R9)", async () => {
    const log = (cmd: string): string => docker(["exec", NAME, "sh", "-c", cmd]);
    await ask("443", { path: "/seen-on-443?secret=1" });
    await ask(tunnelPort, { path: "/seen-on-tunnel?secret=1" });
    const lines = log("cat /var/log/caddy/*.log");
    expect(lines).toMatch(/"uri":"\/seen-on-443"/);
    expect(lines).toMatch(/"uri":"\/seen-on-tunnel"/);
    expect(lines).not.toContain("secret=1");
    // 1 MiB of long paths, half on each listener: the older lines move to a second file, nothing is lost.
    const long = "x".repeat(8000);
    for (let i = 0; i < 150; i++)
      await ask(i % 2 ? "443" : tunnelPort, { path: `/${long}${String(i)}` });
    expect(Number(log("ls /var/log/caddy | wc -l"))).toBeGreaterThan(1);
    const kept = log(
      "for f in /var/log/caddy/*; do case $f in *.gz) gunzip -c $f;; *) cat $f;; esac; done | grep -c xxxx",
    );
    expect(Number(kept)).toBe(150);
  }, 60_000);

  it("[P5-12] with the app away, neither Caddy leaves a link's token, a cookie or an address in its own log", async () => {
    docker(["stop", "-t", "1", UP]);
    try {
      const headers = { Cookie: "session=marker-cookie", "CF-Connecting-IP": "203.0.113.77" };
      for (const to of ["443", tunnelPort, productionPort] as const)
        expect(
          (await ask(to, { path: "/sign-in/confirm?token=marker-token", headers })).status,
        ).toBeGreaterThanOrEqual(502);
    } finally {
      docker(["start", UP]);
    }
    for (const name of [NAME, PROD]) {
      const { stdout, stderr } = spawnSync("docker", ["logs", name], { encoding: "utf8" });
      const own = stdout + stderr;
      expect(own, name).toContain("/sign-in/confirm"); // the error itself is still there to read
      for (const secret of ["marker-token", "marker-cookie", "203.0.113.77", "remote_ip"])
        expect(own, `${name}: ${secret}`).not.toContain(secret);
    }
  }, 90_000);
});
