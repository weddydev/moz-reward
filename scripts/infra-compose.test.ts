import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { caddyImage } from "./lib/caddy-image";
import manifest from "../src/app/manifest";
import { SHOP_MANIFEST_PATH, shopManifest } from "../src/lib/shop-manifest";

/**
 * P0-15 infra lint: the staging/production Compose stacks, Caddyfiles and Redis configs keep the security and
 * resource rules of SECURITY §11, ARCHITECTURE §9 and infra/RESOURCES.md (the P0-15 design check's "CI lint").
 */
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");

type Service = Record<string, unknown> & {
  ports?: string[];
  environment?: Record<string, string>;
  volumes?: string[];
  networks?: string[];
  entrypoint?: string[];
  command?: string[];
  env_file?: { path: string; required: boolean }[];
};
type ComposeFile = {
  services: Record<string, Service>;
  networks?: Record<string, { internal?: boolean }>;
};

const load = (file: string): ComposeFile => parse(read(file), { merge: true }) as ComposeFile;
const base = load("infra/compose/compose.yml");
const ENVS = ["staging", "production"] as const;
type Env = (typeof ENVS)[number];

/** Compose's merge for the keys these files use: maps merge, sequences of volumes append, the rest replaces. */
function stack(env: Env): Record<string, Service> {
  const override = load(`infra/compose/${env}.yml`).services;
  const names = new Set([...Object.keys(base.services), ...Object.keys(override)]);
  const out: Record<string, Service> = {};
  for (const name of names) {
    const b = base.services[name] ?? {};
    const o = override[name] ?? {};
    out[name] = {
      ...b,
      ...o,
      environment: { ...b.environment, ...o.environment },
      volumes: [...(b.volumes ?? []), ...(o.volumes ?? [])],
      // Compose appends env_file lists (checked with `docker compose config`, P2-16 step N).
      ...(b.env_file || o.env_file
        ? { env_file: [...(b.env_file ?? []), ...(o.env_file ?? [])] }
        : {}),
    };
  }
  return out;
}

/** The redis-server settings a service starts with: `--name value` pairs of entrypoint + command (KI-292). */
function redisSettings(s: Service | undefined): Record<string, string> {
  const args = [...(s?.entrypoint ?? []), ...(s?.command ?? [])];
  expect(args.slice(0, 2)).toEqual(["docker-entrypoint.sh", "redis-server"]);
  const out: Record<string, string> = {};
  for (let i = 2; i < args.length; i += 2) {
    const name = args[i] ?? "";
    expect(name).toMatch(/^--[a-z-]+$/);
    expect(out, name).not.toHaveProperty(name.slice(2));
    out[name.slice(2)] = args[i + 1] ?? "missing";
  }
  return out;
}

const MIB = 1024 * 1024;
function bytes(limit: unknown): number {
  const m = /^(\d+(?:\.\d+)?)([mg])$/.exec(String(limit));
  if (!m?.[1] || !m[2]) throw new Error(`unparsable memory limit ${String(limit)}`);
  return Number(m[1]) * (m[2] === "g" ? 1024 : 1) * MIB;
}

/** `| Staging | web ×2 | 512 MB each (1 GB) |` → { "web-1": 512 MiB, "web-2": 512 MiB }. */
function budget(env: Env): Record<string, number> {
  const label = env === "staging" ? "Staging" : "Production";
  const out: Record<string, number> = {};
  for (const line of read("infra/RESOURCES.md").split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells[1] !== label || !cells[2] || !cells[3]) continue;
    const size = /^(\d+(?:\.\d+)?) (GB|MB)/.exec(cells[3]);
    if (!size?.[1] || !size[2]) continue;
    const value = Number(size[1]) * (size[2] === "GB" ? 1024 : 1) * MIB;
    const name = cells[2].split(" ")[0] ?? "";
    if (cells[2].startsWith("web ×2")) {
      out["web-1"] = value;
      out["web-2"] = value;
    } else out[name] = value;
  }
  return out;
}

describe("[P0-15] compose stacks", () => {
  it("[P0-15] never uses host networking or privileged mode; no host port except staging Caddy's 443 (T-5)", () => {
    for (const file of ["compose.yml", "staging.yml", "production.yml"]) {
      const text = read(`infra/compose/${file}`);
      expect(text, file).not.toMatch(/^\s*(network_mode|privileged|cap_add|devices):/m);
      if (file !== "staging.yml") expect(text, file).not.toMatch(/^\s*ports:/m);
    }
    expect(read("infra/compose/staging.yml").match(/^\s*ports:/gm)).toHaveLength(1);
    const staging = stack("staging");
    for (const [name, s] of Object.entries(staging)) {
      if (name !== "caddy") expect(s.ports, name).toBeUndefined();
    }
    // IPv4 TCP 443 only: no port 80, no UDP (HTTP/3), no IPv6 listener the IPv4 firewall wouldn't cover.
    expect(staging.caddy?.ports).toEqual(["0.0.0.0:443:443/tcp"]);
    expect(stack("production").caddy?.ports).toBeUndefined();
  });

  it("[P0-15] staging's ingress bridge has a fixed name for the firewall and no masquerade (Caddy can't get out)", () => {
    const nets = load("infra/compose/staging.yml").networks as Record<
      string,
      { driver_opts?: Record<string, string> }
    >;
    expect(Object.keys(nets)).toEqual(["ingress", "edge", "tunnel_egress"]);
    expect(nets.ingress?.driver_opts).toEqual({
      "com.docker.network.bridge.name": "moz-stg-in",
      "com.docker.network.bridge.enable_ip_masquerade": "false",
    });
    expect(read("infra/host/moz-origin-firewall")).toContain("readonly BRIDGE=moz-stg-in");
    // Release 1 of P5-12 step F; release 2 makes it ["edge", "app"] and drops the ports above and this bridge.
    expect(stack("staging").caddy?.networks).toEqual(["ingress", "app", "edge"]);
  });

  it("[P5-12] both envs run their own Tunnel: one image, one hardening, only the CPU limit differs (step F)", () => {
    expect(base.services.cloudflared).toBeUndefined();
    const { cpus, ...staging } = stack("staging").cloudflared ?? {};
    const production = stack("production").cloudflared ?? {};
    expect(staging).toEqual(production);
    expect(cpus).toBe(0.1);
    expect(production.networks).toEqual(["edge", "tunnel_egress"]);
    expect(production.env_file).toEqual([
      { path: "${MOZ_ETC:?}/env/cloudflared.env", required: true },
    ]);
    expect(stack("production").caddy?.networks).toEqual(["edge", "app"]);
    for (const env of ENVS) {
      const file = load(`infra/compose/${env}.yml`);
      expect(file.networks?.edge, env).toEqual({ internal: true });
      // Nothing else joins the tunnel's networks: `edge` is cloudflared and Caddy, `tunnel_egress` cloudflared alone.
      const on = (net: string): string[] =>
        Object.entries(stack(env))
          .filter(([, svc]) => svc.networks?.includes(net))
          .map(([name]) => name)
          .sort();
      expect(on("edge"), env).toEqual(["caddy", "cloudflared"]);
      expect(on("tunnel_egress"), env).toEqual(["cloudflared"]);
    }
  });

  it("[P5-12] the Tunnel logs no request URL (R6) and is healthy only when connected (R8)", () => {
    for (const env of ENVS) {
      const { command, healthcheck } = stack(env).cloudflared ?? {};
      // At error level cloudflared logs a failed request's whole URL; nothing but `fatal` keeps it out.
      expect(command, env).toEqual([
        "tunnel",
        "--no-autoupdate",
        "--loglevel",
        "fatal",
        "--metrics",
        "127.0.0.1:2000",
        // On by default: metrics and pprof for anyone signed in to the Cloudflare account.
        "--management-diagnostics=false",
        "run",
      ]);
      expect((healthcheck as { test: string[] }).test, env).toEqual([
        "CMD",
        "cloudflared",
        "tunnel",
        "--metrics",
        "127.0.0.1:2000",
        "ready",
      ]);
    }
  });

  it("[P0-15] the origin certificate's key (caddy-tls) is mounted into staging's Caddy only, read-only", () => {
    // Caddy runs as gid 1000, the app's gid too: the files are 0640 root:1000, so a mount anywhere else would
    // hand the key to the app (C1b item 14).
    for (const env of ENVS) {
      for (const [name, s] of Object.entries(stack(env))) {
        const mounts = (s.volumes ?? []).filter((v) => v.includes("caddy-tls"));
        expect(mounts, `${env} ${name}`).toEqual(
          env === "staging" && name === "caddy" ? ["${MOZ_ETC:?}/caddy-tls:/etc/caddy/tls:ro"] : [],
        );
      }
    }
  });

  for (const env of ENVS) {
    const services = stack(env);

    it(`[P0-15] ${env}: every container is hardened and has a memory limit with no swap`, () => {
      for (const [name, s] of Object.entries(services)) {
        expect(s.cap_drop, name).toEqual(["ALL"]);
        expect(s.security_opt, name).toContain("no-new-privileges:true");
        expect(s.read_only, name).toBe(true);
        expect(s.init, name).toBe(true);
        expect(s.restart, name).toBe("unless-stopped");
        expect(s.pids_limit, name).toBeGreaterThan(0);
        expect(s.user ?? "image default", name).not.toMatch(/^(0|root)(:|$)/);
        expect(bytes(s.memswap_limit), name).toBe(bytes(s.mem_limit));
      }
    });

    it(`[P0-15] ${env}: memory limits match infra/RESOURCES.md`, () => {
      const table = budget(env);
      const limits = Object.fromEntries(
        Object.entries(services).map(([name, s]) => [name, bytes(s.mem_limit)]),
      );
      expect(limits).toEqual(table);
    });

    it(`[P0-15] ${env}: third-party images are pinned by digest`, () => {
      for (const [name, s] of Object.entries(services)) {
        const image = String(s.image);
        if (image.startsWith("${MOZ_IMAGE") || image.startsWith("${MOZ_PG_IMAGE")) continue;
        // Built from infra/caddy, whose base is pinned (KI-293 tests below).
        if (name === "caddy") continue;
        expect(image, name).toMatch(/@sha256:[0-9a-f]{64}$/);
      }
    });

    it(`[P0-15] ${env}: data services sit only on internal networks (Postgres also on its wal-g egress)`, () => {
      const nets = { ...base.networks, ...load(`infra/compose/${env}.yml`).networks };
      const internal = (n: string): boolean => nets[n]?.internal === true;
      for (const name of ["redis-queue", "redis-cache"]) {
        expect(services[name]?.networks?.every(internal), name).toBe(true);
      }
      expect(services.postgres?.networks?.filter((n) => !internal(n))).toEqual(["pg_egress"]);
      // Caddy's only non-internal network is how Cloudflare reaches it: none in production (the Tunnel's edge
      // network is internal), the ingress bridge on staging (no masquerade, firewalled to Cloudflare's ranges): with
      // a second one Docker could publish the 443 on a bridge the firewall doesn't match (P5-12 step F, R7).
      expect(services.caddy?.networks?.filter((n) => !internal(n))).toEqual(
        env === "staging" ? ["ingress"] : [],
      );
      for (const [name, s] of Object.entries(services)) {
        if (name !== "postgres") expect(s.networks, name).not.toContain("pg_egress");
      }
    });

    it(`[P0-15] ${env}: secrets come only from per-role env files, never inline`, () => {
      for (const [name, s] of Object.entries(services)) {
        for (const key of Object.keys(s.environment ?? {})) {
          expect(key, name).not.toMatch(/URL|SECRET|KEY|TOKEN|PASSWORD(?!_FILE)/);
        }
      }
      const envFiles = (name: string): string[] =>
        (services[name]?.env_file ?? []).map((f) =>
          f.path.replace(/^.*env\/([\w-]+)\.env\}?$/, f.required ? "$1" : "$1?"),
        );
      // P2-16 step N: staging web also reads the optional load-test.env; production and the worker never do.
      const web = env === "staging" ? ["web", "load-test?"] : ["web"];
      expect(envFiles("web-1")).toEqual(web);
      expect(envFiles("web-2")).toEqual(web);
      expect(envFiles("worker")).toEqual(["worker"]);
      // fu-A-p512host D: moz-deploy names a smaller file when it wrote one; an older moz-deploy sets nothing.
      expect(services.worker?.env_file).toEqual([
        { path: "${MOZ_WORKER_ENV:-${MOZ_ETC:?}/env/worker.env}", required: true },
      ]);
      for (const [name, s] of Object.entries(services))
        if (!name.startsWith("web-") || env !== "staging")
          expect(JSON.stringify(s.env_file ?? []), name).not.toContain("load-test");
    });

    it(`[P0-15] ${env}: the worker drains for 60 s before a kill (C-27) and skips the web healthcheck`, () => {
      const worker = services.worker;
      const grace = /^(\d+)s$/.exec(String(worker?.stop_grace_period));
      expect(Number(grace?.[1])).toBeGreaterThanOrEqual(75);
      expect(worker?.healthcheck).toEqual({ disable: true });
      expect(worker?.command).toEqual(["node", "cli/worker.mjs"]);
    });

    it(`[P0-15] ${env}: Postgres settings (scram, no statement logging, connection budget)`, () => {
      const flags = (services.postgres?.command ?? []).filter((_, i, all) => all[i - 1] === "-c");
      expect(flags).toContain("hba_file=/etc/postgresql/pg_hba.conf");
      expect(flags).toContain("password_encryption=scram-sha-256");
      expect(flags).toContain("log_statement=none");
      // IC-4: a failed insert's DETAIL line ("Key (email)=(…) already exists") would put the value in the log.
      expect(flags).toContain("log_error_verbosity=terse");
      expect(flags).toContain(`max_connections=${env === "staging" ? "80" : "100"}`);
    });

    it(`[P0-15] ${env}: WAL is archived through moz-walg only, with its settings and the lever mounted read-only`, () => {
      const flags = (services.postgres?.command ?? []).filter((_, i, all) => all[i - 1] === "-c");
      expect(flags).toContain("archive_mode=on");
      expect(flags).toContain("archive_timeout=60");
      expect(flags).toContain("archive_command=/usr/local/bin/moz-walg wal-push %p");
      expect(flags.filter((f) => f.startsWith("archive_command="))).toHaveLength(1);
      expect(services.postgres?.volumes).toEqual(
        expect.arrayContaining([
          "${MOZ_ETC:?}/walg:/run/moz/walg:ro",
          "${MOZ_ETC:?}/backup-lever:/run/moz/backup-lever:ro",
        ]),
      );
      expect(services.worker?.volumes).toContain(
        "${MOZ_ETC:?}/backup-lever:/run/moz/backup-lever:ro",
      );
      // No other service sees the wal-g settings (they hold the B2 key pair).
      for (const [name, svc] of Object.entries(services)) {
        if (name === "postgres") continue;
        expect(JSON.stringify(svc.volumes ?? []), name).not.toContain("/walg");
      }
    });

    it(`[P0-15] ${env}: Redis maxmemory and Node heap stay inside the container limits`, () => {
      for (const name of ["redis-queue", "redis-cache"]) {
        const s = services[name];
        const command = s?.command ?? [];
        const max = command[command.indexOf("--maxmemory") + 1];
        expect(command, name).toContain("--maxmemory");
        expect(bytes(String(max).replace("mb", "m")), name).toBeLessThan(bytes(s?.mem_limit));
      }
      for (const name of ["web-1", "web-2", "worker"]) {
        const s = services[name];
        const heap = /--max-old-space-size=(\d+)/.exec(s?.environment?.NODE_OPTIONS ?? "");
        expect(Number(heap?.[1]) * MIB, name).toBeLessThanOrEqual(bytes(s?.mem_limit) * 0.8);
      }
    });
  }

  it("[P6-01] shop-move.yml only takes away the worker's log driver, core files and restarts (T-34)", () => {
    const added = load("infra/compose/shop-move.yml");
    // With what the worker already is (above: memswap = mem, read-only, no capabilities), and nothing loosened.
    expect(added).toEqual({
      services: {
        worker: { restart: "no", logging: { driver: "none" }, ulimits: { core: 0 } },
      },
    });
    // Node writes no heap snapshot or diagnostic report unless it is told to.
    for (const env of ENVS)
      expect(stack(env).worker?.environment?.NODE_OPTIONS).toMatch(/^--max-old-space-size=\d+$/);
  });

  it("[P0-15] staging has CPU limits on every container, 1.7 in total (RESOURCES.md); production has none", () => {
    const staging = Object.entries(stack("staging"));
    for (const [name, s] of staging) expect(typeof s.cpus, name).toBe("number");
    const total = staging.reduce((sum, [, s]) => sum + Number(s.cpus), 0);
    expect(total).toBeCloseTo(1.7, 6);
    expect(read("infra/RESOURCES.md")).toContain("Staging: `cpus` 1.7 in total");
    // KI-292: at 0.05 the queue needed 107 s to load its file on staging.
    expect(stack("staging")["redis-queue"]?.cpus).toBeGreaterThanOrEqual(0.25);
    for (const [name, s] of Object.entries(stack("production")))
      expect(s.cpus, name).toBeUndefined();
  });

  it("[P0-15] Umami runs in production only", () => {
    expect(stack("staging").umami).toBeUndefined();
    expect(stack("production").umami).toBeDefined();
  });
});

describe("[P0-15] Caddy", () => {
  const common = read("infra/caddy/common.caddy");
  const staging = read("infra/caddy/Caddyfile.staging");
  const production = read("infra/caddy/Caddyfile.production");

  it("[P0-15] overwrites any client X-Request-Id (C-23) and hides the server", () => {
    expect(common).toContain("request_header X-Request-Id {http.request.uuid}");
    expect(common).toContain("header -Server");
  });

  it("[P0-15] access logs drop query strings, headers and client IPs", () => {
    for (const rule of [
      'request>uri regexp "\\?.*$" ""',
      "request>headers delete",
      "resp_headers delete",
      "request>remote_ip delete",
      "request>client_ip delete",
    ]) {
      expect(common).toContain(rule);
    }
  });

  it("[P5-12] the access log is group-readable (the worker reads it for C-305) and kept 180 days (C-315, IC-4)", () => {
    // Caddy writes files 0600 unless told otherwise; the worker runs as gid 1000 on the setgid caddy-logs folder.
    expect(common).toMatch(/output file \/var\/log\/caddy\/access\.log \{[^}]*\n\t\t\tmode 0640\n/);
    expect(common).toMatch(/\n\t\t\troll_keep_for 4320h\n/);
    // Files are also dropped by number: 180 daily ones and 20 more for days that pass roll_size.
    expect(common).toMatch(/\n\t\t\troll_keep 200\n/);
    // A daily roll: a size-only roll can keep a quiet log's lines past 180 days.
    expect(common).toMatch(/\n\t\t\troll_interval 24h\n/);
  });

  it("[IC-4] Caddy's own error log (a 502) carries no IP, header or query string into the 180-day journal", () => {
    for (const file of [staging, production]) {
      const log = /\n\tlog default \{\n([\s\S]*?)\n\t\}\n/.exec(file)?.[1] ?? "";
      expect(log).toContain("format filter {");
      expect(log).toContain('request>uri regexp "\\?.*$" ""');
      for (const field of ["headers", "remote_ip", "remote_port", "client_ip", "tls"])
        expect(log).toContain(`request>${field} delete`);
    }
  });

  it("[P5-12] both envs: no trusted_proxies, and X-Forwarded-Host set by Caddy (step F, R1)", () => {
    // With `trusted_proxies private_ranges` a client's own X-Forwarded-Host reached the app through cloudflared, and
    // Next's Server Action origin check reads it before Host (tests/integration/caddy-mtls.test.ts proves it).
    for (const file of [common, staging, production])
      expect(file).not.toMatch(/^\s*(trusted_proxies|client_ip_headers)\b/m);
    expect(common).toMatch(/^\t\t\theader_up X-Forwarded-Host \{hostport\}$/m);
  });

  it("[P5-12] staging: the 443 and the Tunnel listener are one shared body; only TLS differs (step F, R9)", () => {
    const sites = [...staging.matchAll(/^(https?:\/\/\S*) \{\n([\s\S]*?)^\}/gm)].map((m) => [
      m[1],
      (m[2] ?? "").replace(/^\ttls [\s\S]*?^\t\}\n/m, "").trim(),
    ]);
    expect(sites).toEqual([
      ["https://:443", "import staging_site"],
      ["http://:80", "import staging_site"],
    ]);
  });

  it("[P0-15] both envs: admin API and automatic HTTPS off, unknown hosts get 404", () => {
    for (const file of [staging, production]) {
      expect(file).toContain("admin off");
      expect(file).toContain("auto_https off");
    }
    expect(production).toMatch(/^http:\/\/ \{\n\trespond 404\n\}/m);
    // Staging: one https site for every name (client cert on every handshake); only APP_HOST reaches the app.
    expect(staging).toMatch(/^\t@app host \{\$APP_HOST\}\n\thandle @app \{/m);
    expect(staging).toMatch(/^\thandle \{\n\t\trespond 404\n\t\}/m);
  });

  it("[P0-15] staging: Cloudflare origin-pull client certificate required, Origin certificate, TLS ≥ 1.2", () => {
    expect(staging).toMatch(/^https:\/\/:443 \{/m);
    expect(staging).toContain("tls /etc/caddy/tls/origin.crt /etc/caddy/tls/origin.key {");
    expect(staging).toContain("mode require_and_verify");
    expect(staging).toContain("trust_pool file /etc/caddy/cloudflare-origin-pull-ca.pem");
    expect(staging).toContain("protocols tls1.2 tls1.3");
    expect(staging).toContain("strict_sni_host on");
    // The certificate is asked for on 443 alone; the Tunnel's listener is plain HTTP on the internal network.
    expect(staging.match(/client_auth \{/g)).toHaveLength(1);
    expect(read("infra/caddy/cloudflare-origin-pull-ca.pem")).toMatch(
      /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n$/,
    );
  });

  // DR-02 (T-23): staging is open for the client's demo; P6 puts a login back and flips this test.
  it("[DR-02] staging: no basic auth (T-23), noindex on every handle, credentials stripped before the app, no Umami", () => {
    expect(staging).not.toContain("basic_auth");
    const handles = staging.match(/^\thandle @\w+ \{[\s\S]*?^\t\}/gm) ?? [];
    expect(handles.length).toBeGreaterThanOrEqual(3);
    for (const h of handles) {
      expect(h).toContain('header X-Robots-Tag "noindex, nofollow"');
      expect(h).toMatch(/request_header (@not_bearer )?-Authorization/);
    }
    expect(staging).toContain('header X-Robots-Tag "noindex, nofollow"');
    expect(staging).toContain("request_header -Authorization");
    expect(staging).not.toContain("umami:3000");
  });

  // fu-B-pwa-staging (DECISIONS 13 Dec): Chrome fetches the manifest and its icons without credentials, so these
  // exact files skip basic auth, GET/HEAD only. Pinned to the manifest's icons and screenshots: a new one fails here
  // until the Caddyfile list has it. `/offline` is there because the worker fetches it without credentials (P5-02).
  it("[P0-15][DI-06] staging: exactly the PWA install files skip basic auth (GET/HEAD, raw URI, no credentials passed on)", () => {
    // DI-06: the shop app's manifest too; its icons are the customer app's (already listed).
    expect((shopManifest().icons ?? []).map((i) => i.src)).toEqual(
      (manifest().icons ?? []).map((i) => i.src),
    );
    const expected = [
      "/manifest.webmanifest",
      SHOP_MANIFEST_PATH,
      ...(manifest().icons ?? []).map((icon) => icon.src),
      ...(manifest().screenshots ?? []).map((shot) => shot.src),
      // P5-14: the push notification's status bar picture, named by the worker.
      /^const PUSH_BADGE = "(.*)";$/m.exec(read("public/sw.js"))?.[1],
      "/offline",
      "/sw.js",
      "/.well-known/assetlinks.json",
    ];
    const swList = /^const MANIFEST_FILES = (\[.*\]);$/m.exec(read("public/sw.js"))?.[1];
    // The offline shell keeps only the plain icons: maskable ones and screenshots are for installing, online.
    expect(JSON.parse(swList ?? "null")).toEqual([
      "/manifest.webmanifest",
      ...(manifest().icons ?? []).filter((i) => i.purpose === "any").map((icon) => icon.src),
    ]);
    const block = /^\t@pwa \{\n([\s\S]*?)\n\t\}\n\thandle @pwa \{\n([\s\S]*?)\n\t\}$/m.exec(
      staging,
    );
    const matcher = block?.[1] ?? "";
    const handle = block?.[2] ?? "";
    expect(matcher.split("\n").map((line) => line.trim())).toEqual([
      "host {$APP_HOST}",
      "method GET HEAD",
      expect.stringMatching(/^expression `\{http\.request\.uri\} in \[.*\]`$/),
    ]);
    const list = /in (\[.*\])`$/m.exec(matcher)?.[1];
    expect(JSON.parse(list ?? "null")).toEqual(expected);
    expect(handle.split("\n").map((line) => line.trim())).toEqual([
      'header X-Robots-Tag "noindex, nofollow"',
      "request_header -Authorization",
      "import app_common",
    ]);
    // Named-matcher handles keep their Caddyfile order: this one must come before the basic-auth catch-all.
    expect(staging.indexOf("handle @pwa {")).toBeLessThan(staging.indexOf("handle @app {"));
  });

  it("[P0-15] production: Umami on the app origin for two exact paths only, without cookies (C-36)", () => {
    const handled = [...production.matchAll(/handle (\/u\/\S*) \{/g)].map((m) => m[1]);
    expect(handled).toEqual(["/u/script.js", "/u/api/send"]);
    expect(production.match(/header_up -Cookie/g)).toHaveLength(2);
    expect(production.match(/header_down -Set-Cookie/g)).toHaveLength(2);
    expect(common).toContain("handle /u/* {\n\t\trespond 404");
  });
});

describe("[P5-12] application logs are kept 180 days by time (C-315, IC-4)", () => {
  const daemon = JSON.parse(read("infra/docker/daemon.json")) as Record<string, unknown>;
  const journald = read("infra/host/files/journald/60-moz.conf");
  const harden = read("infra/host/harden.sh");

  it("[P5-12] every container logs to journald, which drops anything older than 180 days", () => {
    expect(daemon["log-driver"]).toBe("journald");
    for (const line of [
      "Storage=persistent",
      "MaxRetentionSec=180day",
      "MaxFileSec=1day",
      "SystemMaxUse=24G",
      // journald's default is 100 files (at most 128 MB each): daily files would go after about 100 days.
      "SystemMaxFiles=1000",
      "RateLimitIntervalSec=0",
    ]) {
      expect(journald).toMatch(new RegExp(`^${line}$`, "m"));
    }
  });

  it("[IC-4] the Privacy Policy, COMPLIANCE §2.6 and the retention schedule say the same 180 days", () => {
    expect(read("src/content/legal/privacy-policy.ts")).toContain("Application logs: 180 days.");
    expect(read("docs/COMPLIANCE.md")).toMatch(/^\| Application logs \| 180 days/m);
    expect(read("docs/compliance/RETENTION_SCHEDULE.md")).toMatch(
      /^\| Application logs \| 180 days \|/m,
    );
  });

  it("[P5-12] harden.sh installs the journald limit before Docker's daemon.json (and restarts journald on change)", () => {
    const journal = harden.indexOf("/etc/systemd/journald.conf.d/60-moz.conf");
    const docker = harden.indexOf('install_file "$DAEMON_JSON" /etc/docker/daemon.json');
    expect(journal).toBeGreaterThan(0);
    expect(journal).toBeLessThan(docker);
    expect(harden.slice(journal, docker)).toContain("systemctl restart systemd-journald");
  });
});

describe("[P0-15] Redis settings (in the compose files, KI-292)", () => {
  for (const env of ENVS) {
    it(`[P0-15] ${env}: both instances: TLS only, ACL users, their eviction policy`, () => {
      for (const [name, policy] of [
        ["redis-queue", "noeviction"],
        ["redis-cache", "allkeys-lru"],
      ] as const) {
        expect(redisSettings(stack(env)[name]), name).toMatchObject({
          port: "0",
          "tls-port": "6379",
          "tls-cert-file": "/tls/server.crt",
          "tls-key-file": "/tls/server.key",
          "tls-ca-cert-file": "/tls/ca.crt",
          "tls-auth-clients": "no",
          "tls-protocols": "TLSv1.2 TLSv1.3",
          aclfile: "/acl/users.acl",
          "protected-mode": "yes",
          "maxmemory-policy": policy,
          dir: "/data",
        });
      }
    });

    it(`[P0-15] ${env}: the queue persists (AOF everysec); the cache keeps nothing on disk`, () => {
      expect(redisSettings(stack(env)["redis-queue"])).toMatchObject({
        appendonly: "yes",
        appendfsync: "everysec",
      });
      expect(redisSettings(stack(env)["redis-cache"])).toMatchObject({
        save: "",
        appendonly: "no",
      });
    });

    it(`[P5-12] ${env}: the queue's append-only file is rewritten from 4 MB, so a restart loads in seconds (KI-292)`, () => {
      expect(redisSettings(stack(env)["redis-queue"])).toMatchObject({
        "auto-aof-rewrite-min-size": "4mb",
        "auto-aof-rewrite-percentage": "100",
      });
    });
  }
});

describe("[P5-12] a release recreates only what it changes (KI-292)", () => {
  // Compose recreates a container when its definition changes, and MOZ_INFRA (the release's own folder), MOZ_TAG and
  // MOZ_IMAGE change with every release. tests/integration/compose-recreate.test.ts asks Compose itself.
  for (const env of ENVS) {
    it(`[P5-12] ${env}: Postgres and both Redis name nothing that belongs to one release`, () => {
      for (const name of ["postgres", "redis-queue", "redis-cache"])
        expect(JSON.stringify(stack(env)[name]), name).not.toMatch(/MOZ_(INFRA|TAG|IMAGE)\b/);
    });

    it(`[P5-12] ${env}: no service mounts files from the release's folder (KI-292, KI-293)`, () => {
      const mounting = Object.entries(stack(env))
        .filter(([, s]) => (s.volumes ?? []).some((v) => v.includes("MOZ_INFRA")))
        .map(([name]) => name);
      expect(mounting).toEqual([]);
    });

    it(`[P5-12] ${env}: Caddy's image is named after its files, built on the host and never pulled (KI-293)`, () => {
      const caddy = stack(env).caddy;
      // A changed file in infra/caddy: put the expected name in infra/compose/<env>.yml. Under the old name the
      // release would keep the old configuration.
      expect(caddy?.image).toBe(caddyImage(path.join(root, "infra/caddy"), env));
      // Without `never` Compose asks Docker Hub for the name first, and would run what it got.
      expect(caddy?.pull_policy).toBe("never");
      // The release's folder may only be named in `build`, which is not part of what Compose compares.
      expect(caddy?.build).toEqual({
        context: "${MOZ_INFRA:?}/caddy",
        args: { CADDYFILE: `Caddyfile.${env}` },
      });
      expect(JSON.stringify({ ...caddy, build: undefined })).not.toMatch(/MOZ_(INFRA|TAG|IMAGE)\b/);
    });
  }

  it("[P5-12] Caddy's image is the pinned Caddy plus public files, nothing else (KI-293)", () => {
    const lines = read("infra/caddy/Dockerfile")
      .split("\n")
      .filter((l) => l !== "" && !l.startsWith("#"));
    // Every line is listed: no RUN, no ENV, no secret, no wide COPY (`COPY .` would take whatever is in the folder).
    expect(lines).toEqual([
      expect.stringMatching(/^FROM caddy:[0-9.]+-alpine@sha256:[0-9a-f]{64}$/),
      "ARG CADDYFILE",
      "COPY common.caddy cloudflare-origin-pull-ca.pem /etc/caddy/",
      "COPY ${CADDYFILE} /etc/caddy/Caddyfile",
      "COPY maintenance /srv/maintenance",
    ]);
    // moz-deploy hashes the synthetic login with the Caddy that will check it.
    const base = lines[0]?.slice("FROM ".length) ?? "missing";
    expect(read("infra/host/moz-deploy")).toContain(`readonly CADDY_IMAGE=${base}\n`);
  });

  it("[P5-12] Caddy's own health check keeps a replica that was ready once in rotation while the queue is away", () => {
    expect(read("infra/caddy/common.caddy")).toMatch(
      /^\t\t\thealth_uri \/api\/health\/ready\?for=caddy$/m,
    );
  });
});
