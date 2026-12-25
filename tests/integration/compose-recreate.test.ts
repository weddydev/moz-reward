import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * KI-292: every staging release recreated both Redis containers, because a config file was mounted from the release's
 * own folder. Asks the real Docker Compose, with the variables `moz-deploy` sets, about two releases: the same files
 * under another SHA must be the same service (`config --hash` is what `up` compares), and a changed setting must not.
 * redis-cache is also started for real (it keeps nothing on disk, so the test leaves no volume behind).
 */
const root = path.resolve(import.meta.dirname, "..", "..");
const PROJECT = `moz-it-recreate-${String(process.pid)}`;
const DATA = ["postgres", "redis-queue", "redis-cache"] as const;
let dir = "";

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: env ?? process.env });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} failed: ${r.stderr.slice(0, 600)}`);
  return r.stdout.trim();
}

/** `docker compose` for one release, as moz-deploy's compose() calls it. */
function compose(sha: string, env: string, args: string[]): string {
  const infra = path.join(dir, "releases", sha, "infra");
  return run(
    "docker",
    ["compose", "--progress", "quiet", "-p", PROJECT, "-f", `${infra}/compose/compose.yml`, "-f", `${infra}/compose/${env}.yml`, ...args], // prettier-ignore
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
  );
}

function hashes(sha: string, env: string): Record<string, string> {
  const lines = compose(sha, env, ["config", "--hash", "*"]).split("\n");
  return Object.fromEntries(lines.map((l) => l.split(" ") as [string, string]));
}

function release(sha: string, edit?: (compose: string) => string): void {
  const infra = path.join(dir, "releases", sha, "infra");
  cpSync(path.join(root, "infra/compose"), path.join(infra, "compose"), { recursive: true });
  if (!edit) return;
  const file = path.join(infra, "compose/compose.yml");
  const before = readFileSync(file, "utf8");
  const after = edit(before);
  expect(after).not.toBe(before);
  writeFileSync(file, after);
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "moz-recreate-"));
  const etc = path.join(dir, "etc");
  for (const d of ["env", "redis-cache/tls", "redis-cache/acl"])
    mkdirSync(path.join(etc, d), { recursive: true });
  for (const f of ["web", "worker", "caddy", "umami", "cloudflared"])
    writeFileSync(path.join(etc, "env", `${f}.env`), "");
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
  release("c".repeat(40), (c) => c.replace("- allkeys-lru", "- allkeys-lfu"));
}, 60_000);

afterAll(() => {
  // Containers and networks only; redis-cache has no volume.
  if (dir) compose("a".repeat(40), "staging", ["down", "--timeout", "2"]);
  rmSync(dir, { recursive: true, force: true });
}, 60_000);

describe("[P5-12] a release recreates only what it changes (KI-292)", () => {
  it.each(["staging", "production"])(
    "[P5-12] %s: another SHA with the same files is the same Postgres and Redis to Compose; a changed setting isn't",
    (env) => {
      const [a, b, c] = ["a", "b", "c"].map((s) => hashes(s.repeat(40), env));
      for (const name of DATA) {
        expect(a?.[name], name).toMatch(/^[0-9a-f]{64}$/);
        expect(b?.[name], name).toBe(a?.[name]);
      }
      // The web replicas do change with a release, so the comparison can tell.
      expect(b?.["web-1"]).not.toBe(a?.["web-1"]);
      expect(c?.["redis-cache"]).not.toBe(a?.["redis-cache"]);
      expect(c?.["redis-queue"]).toBe(a?.["redis-queue"]);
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
});
