import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bootstrapHeader, devPostgresImage, ownerUrl, RELEASE_STEPS } from "./release-db-check";

describe("[P2-A close] release database check (KI-120: migrate as the non-superuser owner, like a release)", () => {
  it("sets every password variable bootstrap.sql reads, with Umami off, as psql \\set lines", () => {
    const header = bootstrapHeader({ app: "a1", auth: "b2", worker: "c3" });
    expect(header).toContain("\\set app_password 'a1'");
    expect(header).toContain("\\set auth_password 'b2'");
    expect(header).toContain("\\set worker_password 'c3'");
    expect(header).toContain("\\set with_umami off");
    expect(header).toContain("SET log_statement = 'none';");
    const sql = readFileSync("infra/postgres/bootstrap.sql", "utf8");
    for (const v of sql.matchAll(/:'(\w+)'/g)) {
      if (v[1] === "umami_password") continue; // only under \if :with_umami
      expect(header, `bootstrap.sql reads :'${String(v[1])}'`).toContain(`\\set ${String(v[1])} `);
    }
  });

  it("refuses a password psql would need quoting for (it never reaches argv or a log)", () => {
    expect(() => bootstrapHeader({ app: "x'y", auth: "b", worker: "c" })).toThrow(/URL-safe/);
    expect(() => ownerUrl("a b", 5432)).toThrow(/URL-safe/);
  });

  it("runs the throwaway Postgres on the same image as local services and CI", () => {
    const compose = readFileSync("infra/docker-compose.dev.yml", "utf8");
    expect(devPostgresImage(compose)).toBe("imresamu/postgis:17-3.5");
    expect(() => devPostgresImage("services: {}\n")).toThrow(/postgres image/);
  });

  it("follows moz-deploy's release order: bootstrap, owner password, migrate as moz_owner, bootstrap again, seed as the worker", () => {
    expect(RELEASE_STEPS).toEqual([
      "bootstrap",
      "owner password",
      "migrate as moz_owner",
      "bootstrap again",
      "seed as moz_worker",
      "seed --reset as moz_worker",
    ]);
    const deploy = readFileSync("infra/host/moz-deploy", "utf8");
    const release = deploy.slice(
      deploy.indexOf('log "bootstrap"'),
      deploy.indexOf('log "rolling web"'),
    );
    const order = [
      "run_bootstrap",
      "set_owner_password",
      "run_migrations",
      "run_bootstrap",
      "cli/seed.mjs",
    ];
    let at = 0;
    for (const step of order) {
      const next = release.indexOf(step, at);
      expect(next, `${step} after position ${String(at)} in cmd_release`).toBeGreaterThanOrEqual(0);
      at = next + step.length;
    }
  });

  it("connects as moz_owner to the moz database on loopback", () => {
    expect(ownerUrl("abc123", 55432)).toBe("postgres://moz_owner:abc123@127.0.0.1:55432/moz");
  });
});
