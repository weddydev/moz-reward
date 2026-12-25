import { execFile, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caddyImage } from "../../scripts/lib/caddy-image";
import type { TLSSocket } from "node:tls";

/**
 * KI-292: every staging release recreated both Redis containers, because a config file was mounted from the release's
 * own folder. Asks the real Docker Compose, with the variables `moz-deploy` sets, about two releases: the same files
 * under another SHA must be the same service (`config --hash` is what `up` compares), and a changed setting must not.
 * redis-cache is also started for real (it keeps nothing on disk, so the test leaves no volume behind).
 *
 * KI-293: Caddy had the same fault, and each recreation cut the site off for seconds. Its files are in an image named
 * after their content; staging's Caddy is started for real here, with its own TLS and client-certificate check.
 */
const root = path.resolve(import.meta.dirname, "..", "..");
const PROJECT = `moz-it-recreate-${String(process.pid)}`;
const KEPT = ["postgres", "redis-queue", "redis-cache", "caddy"] as const;
// A name no site block knows: Caddy answers it itself, with the last handle's `respond 404`.
const HOST = "other.test";
const BASIC_HASH = "$2a$14$notARealHashButItMustNeverBeInAnImageOrItsHistory00000";
let dir = "";
let caddyPort = 0;
const built = new Set<string>();

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: env ?? process.env });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} failed: ${r.stderr.slice(0, 600)}`);
  return r.stdout.trim();
}

/** `docker compose` for one release, as moz-deploy's compose() calls it (plus the test's own port and bridge name). */
function composeCall(sha: string, env: string, args: string[]): [string[], NodeJS.ProcessEnv] {
  const infra = path.join(dir, "releases", sha, "infra");
  const extra = env === "staging" ? ["-f", path.join(dir, "test.yml")] : [];
  return [
    ["compose", "--progress", "quiet", "-p", PROJECT, "-f", `${infra}/compose/compose.yml`, "-f", `${infra}/compose/${env}.yml`, ...extra, ...args], // prettier-ignore
    {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      MOZ_TAG: sha,
      MOZ_IMAGE: `moz-rewards-${env}:${sha}`,
      MOZ_PG_IMAGE: "moz-postgres:0123456789abcdef",
      MOZ_ETC: path.join(dir, "etc"),
      MOZ_DATA: path.join(dir, "data"),
      MOZ_INFRA: infra,
    },
  ];
}

function compose(sha: string, env: string, args: string[]): string {
  const [argv, vars] = composeCall(sha, env, args);
  return run("docker", argv, vars);
}

function hashes(sha: string, env: string): Record<string, string> {
  const lines = compose(sha, env, ["config", "--hash", "*"]).split("\n");
  return Object.fromEntries(lines.map((l) => l.split(" ") as [string, string]));
}

/** A release's infra/ on the host. Its Cloudflare CA is the test's, so the test can be Cloudflare. */
function release(sha: string, edit: Record<string, (text: string) => string> = {}): void {
  const infra = path.join(dir, "releases", sha, "infra");
  for (const d of ["compose", "caddy"])
    cpSync(path.join(root, "infra", d), path.join(infra, d), { recursive: true });
  cpSync(path.join(dir, "pull-ca.crt"), path.join(infra, "caddy/cloudflare-origin-pull-ca.pem"));
  for (const [name, change] of Object.entries(edit)) {
    const before = readFileSync(path.join(infra, name), "utf8");
    const after = change(before);
    expect(after).not.toBe(before);
    writeFileSync(path.join(infra, name), after);
  }
  // What a developer does after changing a file in infra/caddy (scripts/infra-compose.test.ts asks for it).
  for (const env of ["staging", "production"] as const) {
    const image = caddyImage(path.join(infra, "caddy"), env);
    const file = path.join(infra, `compose/${env}.yml`);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/image: moz-caddy:\S+/, `image: ${image}`),
    );
    if (env === "staging") built.add(image);
  }
}

const EC = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-sha256"]; // prettier-ignore

/** staging's origin pair (self-signed), where `moz-deploy write-env staging origin-tls` puts it. */
function originPair(): string {
  const tls = path.join(dir, "etc/caddy-tls");
  run("openssl", ["req", "-x509", "-new", ...EC, "-days", "2", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`, "-keyout", `${tls}/origin.key`, "-out", `${tls}/origin.crt`]); // prettier-ignore
  run("chmod", ["-R", "a+rX", tls]);
  return readFileSync(`${tls}/origin.crt`, "utf8");
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

type Answer = { status: number; cert: string } | { error: string };

/** One request on a new connection, with Cloudflare's client certificate or without any. */
function ask(client = true): Promise<Answer> {
  const pem = (f: string): string => readFileSync(path.join(dir, f), "utf8");
  return new Promise((resolve) => {
    const req = https.get(
      {
        host: "127.0.0.1",
        port: caddyPort,
        servername: HOST,
        headers: { Host: HOST },
        ca: pem("etc/caddy-tls/origin.crt"),
        ...(client ? { cert: pem("client.crt"), key: pem("client.key") } : {}),
        agent: false,
        timeout: 5000,
      },
      (res) => {
        const cert = (res.socket as TLSSocket).getPeerX509Certificate()?.toString() ?? "";
        res.resume();
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, cert });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve({ error: err.code ?? err.message });
    });
  });
}

/** `up caddy` as moz-deploy's roll_rest runs it, then the container's id once it answers. */
async function upCaddy(sha: string, ...extra: string[]): Promise<string> {
  const [argv, env] = composeCall(sha, "staging", ["up", "-d", "--no-deps", ...extra, "--wait", "--wait-timeout", "60", "caddy"]); // prettier-ignore
  await promisify(execFile)("docker", argv, { env });
  await expect.poll(() => ask(), { timeout: 30_000 }).toHaveProperty("status");
  return compose(sha, "staging", ["ps", "-q", "caddy"]);
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "moz-recreate-"));
  const etc = path.join(dir, "etc");
  for (const d of ["env", "redis-cache/tls", "redis-cache/acl", "caddy-tls"])
    mkdirSync(path.join(etc, d), { recursive: true });
  // Caddy (65534) writes its access log here.
  mkdirSync(path.join(dir, "data/caddy-logs"), { recursive: true });
  run("chmod", ["0777", path.join(dir, "data/caddy-logs")]);
  for (const f of ["web", "worker", "caddy", "umami", "cloudflared"])
    writeFileSync(path.join(etc, "env", `${f}.env`), "");
  writeFileSync(
    path.join(etc, "env/caddy.env"),
    `APP_HOST='app.test'\nBASIC_AUTH_USER='moz'\nBASIC_AUTH_HASH='${BASIC_HASH}'\n`,
  );
  caddyPort = await freePort();
  writeFileSync(
    path.join(dir, "test.yml"),
    [
      "services:",
      "  caddy:",
      `    ports: !override ["127.0.0.1:${String(caddyPort)}:443/tcp"]`,
      // Compose would create the volumes of everything Caddy depends on, and nothing here removes a volume.
      "    depends_on: !reset []",
      "networks:",
      "  ingress:",
      "    driver_opts:",
      `      com.docker.network.bridge.name: mozit${String(process.pid)}`,
      "",
    ].join("\n"),
  );
  const at = (f: string): string => path.join(dir, f);
  run("openssl", ["req", "-x509", "-new", ...EC, "-days", "2", "-subj", "/CN=pull-ca", "-keyout", at("pull-ca.key"), "-out", at("pull-ca.crt")]); // prettier-ignore
  run("openssl", ["req", "-new", ...EC, "-subj", "/CN=client", "-keyout", at("client.key"), "-out", at("client.csr")]); // prettier-ignore
  writeFileSync(at("client.ext"), "extendedKeyUsage=clientAuth\n");
  run("openssl", ["x509", "-req", "-in", at("client.csr"), "-CA", at("pull-ca.crt"), "-CAkey", at("pull-ca.key"), "-CAcreateserial", "-days", "2", "-sha256", "-extfile", at("client.ext"), "-out", at("client.crt")]); // prettier-ignore
  originPair();
  const tls = path.join(etc, "redis-cache/tls");
  // A self-signed server certificate that is its own CA (`named_curve`: macOS's LibreSSL writes the curve out in
  // full otherwise, which Redis's OpenSSL refuses).
  run("openssl", ["req", "-x509", "-new", "-nodes", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-pkeyopt", "ec_param_enc:named_curve", "-sha256", "-days", "2", "-subj", "/CN=redis-cache", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", `${tls}/server.key`, "-out", `${tls}/server.crt`]); // prettier-ignore
  cpSync(`${tls}/server.crt`, `${tls}/ca.crt`);
  run("chmod", ["-R", "a+rX", etc]);
  writeFileSync(
    path.join(etc, "redis-cache/acl/users.acl"),
    "user default off\nuser health on nopass -@all +ping\nuser probe on nopass ~* &* +@all\n",
  );
  release("a".repeat(40));
  release("b".repeat(40));
  release("c".repeat(40), {
    "compose/compose.yml": (c) => c.replace("- allkeys-lru", "- allkeys-lfu"),
    "caddy/Caddyfile.staging": (c) => c.replace(/respond 404(?=\n\t\}\n\}\n$)/, "respond 410"),
    "caddy/Caddyfile.production": (c) => c.replace("Retry-After 3600", "Retry-After 1800"),
  });
}, 60_000);

afterAll(() => {
  // Containers and networks only; redis-cache and caddy have no volume. Then the images built from the test's files.
  if (dir) compose("a".repeat(40), "staging", ["down", "--timeout", "2"]);
  for (const image of built) spawnSync("docker", ["image", "rm", image]);
  rmSync(dir, { recursive: true, force: true });
}, 60_000);

describe("[P5-12] a release recreates only what it changes (KI-292, KI-293)", () => {
  it.each(["staging", "production"])(
    "[P5-12] %s: another SHA with the same files is the same Postgres, Redis and Caddy to Compose; a changed setting isn't",
    (env) => {
      const [a, b, c] = ["a", "b", "c"].map((s) => hashes(s.repeat(40), env));
      for (const name of KEPT) {
        expect(a?.[name], name).toMatch(/^[0-9a-f]{64}$/);
        expect(b?.[name], name).toBe(a?.[name]);
      }
      // The web replicas do change with a release, so the comparison can tell.
      expect(b?.["web-1"]).not.toBe(a?.["web-1"]);
      expect(c?.["redis-cache"]).not.toBe(a?.["redis-cache"]);
      expect(c?.["redis-queue"]).toBe(a?.["redis-queue"]);
      expect(c?.caddy).not.toBe(a?.caddy);
    },
    60_000,
  );

  it("[P5-12] `up` keeps the running redis-cache over a release and recreates it for a changed setting", () => {
    const up = (sha: string): string => {
      compose(sha, "staging", ["up", "-d", "--wait", "--wait-timeout", "60", "redis-cache"]);
      return compose(sha, "staging", ["ps", "-q", "redis-cache"]);
    };
    const setting = (id: string, name: string): string =>
      run("docker", ["exec", id, "redis-cli", "--tls", "--cacert", "/tls/ca.crt", "--user", "probe", "--pass", "x", "--no-auth-warning", "-h", "127.0.0.1", "config", "get", name]) // prettier-ignore
        .split("\n")
        .slice(1)
        .join("\n");
    const first = up("a".repeat(40));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(setting(first, "maxmemory-policy")).toBe("allkeys-lru");
    expect(setting(first, "save")).toBe("");
    expect(setting(first, "tls-protocols")).toBe("TLSv1.2 TLSv1.3");
    expect(up("b".repeat(40))).toBe(first);
    const changed = up("c".repeat(40));
    expect(changed).not.toBe(first);
    expect(setting(changed, "maxmemory-policy")).toBe("allkeys-lfu");
  }, 180_000);

  it("[P5-12] `up` keeps the running Caddy over a release, without one lost request; changed files apply, and old ones on a rollback (KI-293)", async () => {
    const [a, b, c] = ["a", "b", "c"].map((s) => s.repeat(40)) as [string, string, string];
    // The first `up` finds no image of that name and builds it. The second is the baseline: Compose 2.38 (CI's) notes no
    // image id for one it has just built and recreates once more; 2.24, 2.40 and 5.x (the host's) don't.
    await upCaddy(a);
    const first = await upCaddy(a);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await ask()).toMatchObject({ status: 404 });
    expect(await ask(false)).toHaveProperty("error");

    // The same files under another SHA, with requests all the way through.
    const answers: Answer[] = [];
    const rolled = new AbortController();
    const load = (async () => {
      while (!rolled.signal.aborted) answers.push(await ask());
    })();
    const kept = await upCaddy(b);
    rolled.abort();
    await load;
    expect(kept).toBe(first);
    expect(answers.length).toBeGreaterThan(5);
    expect(answers.filter((r) => !("status" in r) || r.status !== 404)).toEqual([]);

    // Changed files: another container with the new answer, and still no way in without the client certificate.
    const changed = await upCaddy(c);
    expect(changed).not.toBe(first);
    expect(await ask()).toMatchObject({ status: 410 });
    expect(await ask(false)).toHaveProperty("error");

    // The rollback is the old files again.
    expect(await upCaddy(a)).not.toBe(changed);
    expect(await ask()).toMatchObject({ status: 404 });
    expect(await ask(false)).toHaveProperty("error");
  }, 240_000);

  it("[P5-12] a new origin certificate, a changed caddy.env and no secret in the image (KI-293)", async () => {
    const a = "a".repeat(40);
    const before = await upCaddy(a);
    // write-env staging origin-tls: the pair is replaced and Caddy recreated by force.
    const pair = originPair();
    const id = await upCaddy(a, "--force-recreate");
    expect(id).not.toBe(before);
    const served = await ask();
    expect("cert" in served && served.cert.trim()).toBe(pair.trim());

    // write-env staging caddy: the next release's plain `up` starts Caddy with the new values.
    const file = path.join(dir, "etc/env/caddy.env");
    writeFileSync(file, readFileSync(file, "utf8").replace("'moz'", "'moz2'"));
    const next = await upCaddy(a);
    expect(next).not.toBe(id);
    expect(run("docker", ["inspect", "-f", "{{json .Config.Env}}", next])).toContain("BASIC_AUTH_USER=moz2"); // prettier-ignore

    const image = run("docker", ["inspect", "-f", "{{.Config.Image}}", next]);
    expect(image).toBe(caddyImage(path.join(dir, "releases", a, "infra/caddy"), "staging"));
    const baked = run("docker", ["image", "inspect", image]) + run("docker", ["history", "--no-trunc", image]); // prettier-ignore
    expect(baked).not.toContain(BASIC_HASH);
    expect(baked).not.toContain("app.test");
    // The key and the certificate are a mount, never a file of the image.
    const files = run("docker", ["run", "--rm", "--network", "none", "--entrypoint", "find", image, "/etc/caddy", "/srv", "-type", "f"]); // prettier-ignore
    expect(files.split("\n").sort()).toEqual([
      "/etc/caddy/Caddyfile",
      "/etc/caddy/cloudflare-origin-pull-ca.pem",
      "/etc/caddy/common.caddy",
      "/srv/maintenance/index.html",
    ]);
  }, 180_000);
});
