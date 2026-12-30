import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findBash } from "../../scripts/lib/find-bash";

/**
 * fu-A-p512host D: the host scripts reach a server only when someone runs harden.sh, so for a while a new release runs
 * with the old moz-deploy, and after a rollback an old release runs with the new one. Each pairing is resolved by the
 * real `docker compose config` (nothing is started): what is in the worker container's environment?
 */
const root = path.resolve(import.meta.dirname, "..", "..");
const helper = path.join(root, "infra", "host", "moz-deploy").replaceAll("\\", "/");
const NEW_PATH = "${MOZ_WORKER_ENV:-${MOZ_ETC:?}/env/worker.env}";
const OLD_PATH = "${MOZ_ETC:?}/env/worker.env";

let t = "";
beforeEach(() => {
  t = mkdtempSync(path.join(tmpdir(), "moz-pairings-")).replaceAll("\\", "/");
  const env = path.join(t, "etc", "staging", "env");
  mkdirSync(env, { recursive: true });
  mkdirSync(path.join(t, "etc", "staging", "secrets"));
  for (const f of ["web", "caddy", "cloudflared"])
    writeFileSync(path.join(env, `${f}.env`), "A='1'\n");
  for (const release of ["new", "old"])
    cpSync(path.join(root, "infra", "compose"), path.join(t, release, "infra", "compose"), {
      recursive: true,
    });
  const file = path.join(t, "old", "infra", "compose", "compose.yml");
  const compose = readFileSync(file, "utf8");
  expect(compose).toContain(NEW_PATH);
  writeFileSync(file, compose.replace(NEW_PATH, OLD_PATH));
});
afterEach(() => {
  rmSync(t, { recursive: true, force: true });
});

const bash = (script: string, input = ""): string => {
  const r = spawnSync(
    findBash(),
    [
      "-c",
      `source "$1"; T=$2; etc_dir() { echo "$T/etc/$1"; }; chown() { :; }; secret() { echo pw; }; ${script}`,
      "_",
      helper,
      t,
    ],
    { input, encoding: "utf8" },
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
};
const WORKER_BODY = "APP_URL=u\nREDIS_KEY_PREFIX=stg:\nVAPID_PRIVATE_KEY=v\nS3_BUCKET=b\n";

/** The host writes the worker's settings. The old script writes worker.env alone, exactly as the new one does. */
function writeEnv(host: "new" | "old"): void {
  bash("cmd_write_env staging worker >/dev/null", WORKER_BODY);
  if (host === "old")
    for (const f of ["worker-daemon", "synthetic"])
      rmSync(path.join(t, "etc", "staging", "env", `${f}.env`));
}

/** The worker's environment names for `up` (daemon) or the synthetic run. */
function workerEnv(
  release: "new" | "old",
  host: "new" | "old",
  kind: "daemon" | "synthetic",
): Set<string> {
  const picked = host === "new" ? bash(`worker_env_file staging ${kind}`) : "";
  const dir = path.join(t, release, "infra", "compose");
  const r = spawnSync(
    "docker",
    [
      ...["compose", "-p", "moz-pairings", "-f", path.join(dir, "compose.yml")],
      ...["-f", path.join(dir, "staging.yml"), "config", "--format", "json"],
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        MOZ_TAG: "x",
        MOZ_IMAGE: "x",
        MOZ_PG_IMAGE: "x",
        MOZ_ETC: path.join(t, "etc", "staging"),
        MOZ_DATA: t,
        MOZ_INFRA: path.join(t, release, "infra"),
        ...(picked ? { MOZ_WORKER_ENV: picked } : {}),
      },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  const config = JSON.parse(r.stdout) as {
    services: Record<string, { environment?: Record<string, string> }>;
  };
  return new Set(Object.keys(config.services.worker?.environment ?? {}));
}

describe.skipIf(process.platform === "win32")(
  "[P5-12] every pairing of old and new release and host scripts (fu-A-p512host D)",
  () => {
    it.each([
      ["old", "old"],
      ["old", "new"],
      ["new", "old"],
    ] as const)(
      "[P5-12] %s release, %s host: the worker and the synthetic run get the full settings, as today",
      (release, host) => {
        writeEnv(host);
        for (const kind of ["daemon", "synthetic"] as const) {
          const names = workerEnv(release, host, kind);
          for (const key of ["DATABASE_URL_AUTH", "DATABASE_URL_WORKER", "VAPID_PRIVATE_KEY"])
            expect(names.has(key), `${kind} ${key}`).toBe(true);
        }
      },
    );

    it("[P5-12] new release, new host: no auth login in the worker, no push or storage keys in the synthetic run", () => {
      writeEnv("new");
      const daemon = workerEnv("new", "new", "daemon");
      expect(daemon.has("DATABASE_URL_AUTH")).toBe(false);
      expect(daemon.has("DATABASE_URL_WORKER") && daemon.has("VAPID_PRIVATE_KEY")).toBe(true);
      const synthetic = workerEnv("new", "new", "synthetic");
      expect(synthetic.has("DATABASE_URL_AUTH") && synthetic.has("DATABASE_URL")).toBe(true);
      expect(synthetic.has("VAPID_PRIVATE_KEY") || synthetic.has("S3_BUCKET")).toBe(false);
    });

    it("[P5-12] new release, new host with stale smaller files (the old script wrote worker.env since): the full file", () => {
      writeEnv("new");
      const later = new Date(Date.now() + 60_000);
      utimesSync(path.join(t, "etc", "staging", "env", "worker.env"), later, later);
      for (const kind of ["daemon", "synthetic"] as const)
        expect(workerEnv("new", "new", kind).has("VAPID_PRIVATE_KEY"), kind).toBe(true);
    });
  },
);
