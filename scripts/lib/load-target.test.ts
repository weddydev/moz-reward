import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  appHost,
  checkTarget,
  classifyHost,
  maintenanceFrom,
  probeMaintenance,
  takeTargetFlags,
  targetHostOf,
  tunnelProblem,
} from "./load-target";

const KNOWN = { production: "app.mozrewards.com", staging: "staging.mozrewards.com" };
const OPEN = { allowProduction: true, targetHost: "app.mozrewards.com" };
const NONE = { allowProduction: false, targetHost: null };
const up = () => Promise.resolve("up" as const);
const down = () => Promise.resolve("down" as const);

describe("[P5-11] load target guard", () => {
  it("[P5-11] reads both hosts from the committed deploy env files", () => {
    expect(appHost(readFileSync("infra/deploy/production.env", "utf8"))).toBe(KNOWN.production);
    expect(appHost(readFileSync("infra/deploy/staging.env", "utf8"))).toBe(KNOWN.staging);
    expect(() => appHost("X=1")).toThrow(/APP_HOST/);
  });

  it("[P5-11] lets this machine through with no flag and never probes it", async () => {
    const probe = vi.fn(down);
    for (const url of ["http://localhost:3000", "http://127.0.0.1:3100", "http://[::1]:3000"])
      expect(await checkTarget(url, KNOWN, NONE, probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it("[P5-11] refuses staging whatever the flags say, in every spelling, before any request", async () => {
    const probe = vi.fn(up);
    for (const url of [
      "https://staging.mozrewards.com",
      "https://STAGING.mozrewards.com",
      "https://staging.mozrewards.com.",
      "https://cdn-staging.mozrewards.com",
      "https://a.staging.mozrewards.com",
    ])
      for (const flags of [NONE, OPEN, { allowProduction: true, targetHost: KNOWN.staging }])
        expect(await checkTarget(url, KNOWN, flags, probe)).toMatch(/staging is never/);
    expect(probe).not.toHaveBeenCalled();
  });

  it("[P5-11] production needs the flag, the exact host, https and the maintenance page", async () => {
    const url = "https://app.mozrewards.com";
    expect(await checkTarget(url, KNOWN, NONE, up)).toMatch(/--allow-production/);
    expect(await checkTarget(url, KNOWN, { ...OPEN, targetHost: null }, up)).toMatch(
      /--target-host app\.mozrewards\.com/,
    );
    expect(await checkTarget(url, KNOWN, { ...OPEN, targetHost: "mozrewards.co" }, up)).toMatch(
      /--target-host/,
    );
    expect(await checkTarget("http://app.mozrewards.com", KNOWN, OPEN, up)).toMatch(/https/);
    expect(await checkTarget(url, KNOWN, OPEN, down)).toMatch(/not behind the maintenance page/);
    expect(await checkTarget(url, KNOWN, OPEN, () => Promise.resolve("unread"))).toMatch(
      /could not read/,
    );
    expect(await checkTarget(url, KNOWN, OPEN, up)).toBeNull();
  });

  it("[P5-11] refuses hosts that are not ours, look-alikes and URLs that hide their host", async () => {
    for (const url of [
      "https://example.com",
      "https://app.mozrewards.com.evil.example",
      "https://stats.mozrewards.com",
      "https://mozrewards.com",
      "http://192.168.1.4:3000",
      "http://localhost.evil.example",
    ])
      expect(await checkTarget(url, KNOWN, OPEN, up)).toMatch(/neither this machine nor/);
    expect(await checkTarget("http://localhost@app.mozrewards.com", KNOWN, OPEN, up)).toMatch(
      /user/,
    );
    expect(await checkTarget("file:///etc/hosts", KNOWN, OPEN, up)).toMatch(/http or https/);
    expect(await checkTarget("https://app.mozrewards.com/x", KNOWN, OPEN, up)).toMatch(
      /origin only/,
    );
    expect(await checkTarget("nonsense", KNOWN, OPEN, up)).toMatch(/not a URL/);
    expect(targetHostOf("http://localhost:3000")).toEqual({ host: "localhost", protocol: "http:" });
    expect(classifyHost("localhost", KNOWN)).toBe("local");
  });

  it("[P5-11] only our own page counts as maintenance: not an overloaded app's 503", async () => {
    const page = readFileSync("infra/caddy/maintenance/index.html", "utf8");
    expect(maintenanceFrom(503, "3600", page)).toBe("up");
    expect(maintenanceFrom(200, "3600", page)).toBe("down");
    expect(maintenanceFrom(503, null, page)).toBe("down");
    expect(maintenanceFrom(503, "3600", "upstream error")).toBe("down");
    // The two values the page is recognised by are what Caddy really sends.
    expect(readFileSync("infra/caddy/Caddyfile.production", "utf8")).toMatch(/Retry-After 3600/);
    const answer = () =>
      Promise.resolve(new Response(page, { status: 503, headers: { "retry-after": "3600" } }));
    expect(await probeMaintenance("https://app.mozrewards.com", answer as typeof fetch)).toBe("up");
    const fails = () => Promise.reject(new Error("no route"));
    expect(await probeMaintenance("https://app.mozrewards.com", fails as typeof fetch)).toBe(
      "unread",
    );
  });

  it("[P5-11] refuses a real environment's sessions against localhost (a tunnel hides the target)", () => {
    // The names come from the app itself: https environments use __Host-, plain-http local ones don't.
    const cookies = readFileSync("src/server/auth/cookies.ts", "utf8");
    expect(cookies).toContain('https ? "__Host-moz" : "moz"');
    expect(tunnelProblem('{"cookieName":"moz.session_token"}')).toBeNull();
    expect(tunnelProblem('{"cookieName":"__Host-moz.session_token"}')).toMatch(/real environment/);
    expect(tunnelProblem("{}")).toMatch(/no cookieName/);
    expect(tunnelProblem("")).toMatch(/not JSON/);
  });

  it("[P5-11] takes its flags out of argv and leaves the tool's", () => {
    expect(
      takeTargetFlags([
        "spike",
        "--allow-production",
        "--target-host",
        "app.mozrewards.com",
        "--x",
      ]),
    ).toEqual({ flags: OPEN, rest: ["spike", "--x"] });
    expect(takeTargetFlags(["--target-host"]).flags).toEqual(NONE);
  });
});
