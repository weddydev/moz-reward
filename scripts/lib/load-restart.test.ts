import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEPLOY_LOCK,
  RESTART_STEPS,
  type RestartTarget,
  containerName,
  healthOf,
  WORKER_STARTED,
  lockCheck,
  logsCommand,
  notReady,
  projectRefusal,
  restartArgs,
  restartCommand,
  resultLines,
  statusCommand,
} from "./load-restart";

const production: RestartTarget = {
  kind: "production",
  project: "moz-production",
  ssh: "talha@203.0.113.7",
  knownHosts: "/k",
};
const local: RestartTarget = { kind: "local", project: "mozp511x", lock: "/tmp/l" };
const step = (service: string) => {
  const s = RESTART_STEPS.find((r) => r.service === service);
  if (!s) throw new Error(service);
  return s;
};

describe("[P5-11] load-restart", () => {
  it("[P5-11] restarts one web replica, the worker, redis-queue and Postgres, in that order", () => {
    expect(RESTART_STEPS.map((s) => containerName(production, s))).toEqual([
      "moz-production-web-1-1",
      "moz-production-worker-1",
      "moz-production-redis-queue-1",
      "moz-production-postgres-1",
    ]);
  });

  it("[P5-11] never touches staging or the developers' own services", () => {
    expect(projectRefusal("moz-production")).toBeNull();
    expect(projectRefusal("mozp511x")).toBeNull();
    expect(projectRefusal("moz-staging")).toMatch(/staging is never/);
    for (const other of ["moz-rewards", "moz-production-2", "mozp511 x", "", "x-mozp511"])
      expect(projectRefusal(other)).toMatch(/must be/);
  });

  it("[P5-11] is a dry run unless told to execute; a lock file only goes with a local stack", () => {
    expect(restartArgs([])).toEqual({ project: "moz-production", execute: false, lock: null });
    expect(restartArgs(["--execute"])).toMatchObject({ execute: true });
    expect(restartArgs(["--project", "mozp511x", "--lock", "/tmp/l"])).toEqual({
      project: "mozp511x",
      execute: false,
      lock: "/tmp/l",
    });
    for (const bad of [["--lock", "/tmp/l"], ["--project", "mozp511x"], ["--project"], ["--force"]])
      expect(restartArgs(bad)).toHaveProperty("error");
  });

  it("[P5-11] each restart runs under moz-deploy's own lock, so never beside a deploy", () => {
    // The lock is the one the host script takes for every command.
    expect(readFileSync("infra/host/moz-deploy", "utf8")).toContain(`exec 9>${DEPLOY_LOCK}`);
    expect(restartCommand(production, step("postgres")).args.slice(-10)).toEqual([
      "--",
      "sudo",
      "flock",
      "-n",
      "-E",
      "75",
      DEPLOY_LOCK,
      "docker",
      "restart",
      "moz-production-postgres-1",
    ]);
    expect(lockCheck(local)).toEqual({
      file: "flock",
      args: ["-n", "-E", "75", "/tmp/l", "true"],
    });
  });

  it("[P5-11] reads names and states only, never a container's environment", () => {
    const words = statusCommand(production).args.join(" ");
    expect(words).toContain("docker ps -a");
    expect(words).not.toMatch(/inspect|exec|env/);
    expect(() => statusCommand({ ...production, ssh: "x;id@203.0.113.7" })).toThrow(/ssh target/);
    expect(() => restartCommand({ ...local, lock: "/tmp/a;b" }, step("worker"))).toThrow(/word/);
  });

  it("[P5-11] reads docker's health, and the exact container (web-1, not web-10)", () => {
    const out = [
      "moz-production-web-1-10=Up 2 hours (healthy)",
      "moz-production-web-1-1=Up 3 seconds (health: starting)",
      "moz-production-worker-1=Up 2 hours",
      "moz-production-redis-queue-1=Up 2 hours (unhealthy)",
      "moz-production-postgres-1=Exited (1) 2 seconds ago",
    ].join("\n");
    expect(RESTART_STEPS.map((s) => healthOf(out, containerName(production, s)))).toEqual([
      "starting",
      "running",
      "unhealthy",
      "down",
    ]);
    expect(healthOf("", "moz-production-worker-1")).toBe("down");
    expect(notReady(out, production)).toEqual([
      "moz-production-web-1-1",
      "moz-production-redis-queue-1",
      "moz-production-postgres-1",
    ]);
  });

  it("[P5-11] the worker counts as back on its own start line, read from the restart on", () => {
    expect(readFileSync("src/worker/index.ts", "utf8")).toContain(`log("${WORKER_STARTED}"`);
    expect(logsCommand(local, step("worker"), 3.2)).toEqual({
      file: "docker",
      args: ["logs", "--since", "4s", "mozp511x-worker-1"],
    });
  });

  it("[P5-11] fails when a service is late, never comes back or was not reached", () => {
    const ok = RESTART_STEPS.map((s) => ({ service: s.service, healthySec: 12.34 }));
    expect(resultLines(ok).pass).toBe(true);
    expect(resultLines(ok).lines[0]).toBe(
      "restart: web-1 healthy after 12.3 s (target ≤ 120 s) met",
    );
    const late = ok.map((r) => (r.service === "worker" ? { ...r, healthySec: 121 } : r));
    expect(resultLines(late).pass).toBe(false);
    expect(resultLines(late).lines[1]).toContain("LATE");
    const cut = resultLines([{ service: "web-1", healthySec: null }]);
    expect(cut.pass).toBe(false);
    expect(cut.lines).toContain("restart: postgres not run");
  });
});
