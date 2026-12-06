import path from "node:path";
import { describe, expect, it } from "vitest";
import { K6_IMAGE, k6Invocation } from "./load-smoke";

const SECRET = "s3cret-basic-pass";
/** Test env objects (ProcessEnv's NODE_ENV is required by Next's types; k6Invocation never reads it). */
const asEnv = (e: Record<string, string>): NodeJS.ProcessEnv => e as unknown as NodeJS.ProcessEnv;
const env = asEnv({
  BASE_URL: "http://localhost:3000",
  STAGING_BASIC_AUTH_USER: "moz",
  STAGING_BASIC_AUTH_PASSWORD: SECRET,
  LOAD_TOKENS_FILE: "/home/me/tokens.json",
  RATE: "30",
  SCAN_RATE: "10",
  SUMMARY_FILE: "/home/me/out/k6-summary.json",
});

describe("[P2-16] k6 invocation (smoke and launch)", () => {
  it("[P2-16] Docker: names only on the line, the scripts folder and token file read-only, the summary folder writable", () => {
    const script = path.resolve("tests/load/launch.js");
    const run = k6Invocation(false, env, script, { uid: 1000, gid: 1000 });
    expect(run.cmd).toBe("docker");
    const line = run.args.join(" ");
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain("moz@");
    for (const name of [
      "STAGING_BASIC_AUTH_PASSWORD",
      "RATE",
      "SCAN_RATE",
      "LOAD_TOKENS_FILE",
      "SUMMARY_FILE",
    ])
      expect(run.args).toContain(name);
    expect(run.args).toContain(`${path.dirname(script)}:/scripts:ro`);
    expect(run.args).toContain("/home/me/tokens.json:/secrets/load-tokens.json:ro");
    expect(run.args).toContain("/home/me/out:/out");
    expect(run.args).toContain("1000:1000");
    expect(run.args.slice(-3)).toEqual([K6_IMAGE, "run", "/scripts/launch.js"]);
    // Values reach the container through the environment only, rewritten to the container's paths.
    expect(run.env.STAGING_BASIC_AUTH_PASSWORD).toBe(SECRET);
    expect(run.env.LOAD_TOKENS_FILE).toBe("/secrets/load-tokens.json");
    expect(run.env.SUMMARY_FILE).toBe("/out/k6-summary.json");
    expect(run.env.BASE_URL).toBe("http://host.docker.internal:3000");
  });

  it("[P2-16] the smoke still runs /scripts/smoke.js, with no summary mount when none is asked for", () => {
    const run = k6Invocation(
      false,
      asEnv({ BASE_URL: "https://staging.example" }),
      path.resolve("tests/load/smoke.js"),
    );
    expect(run.args.slice(-1)).toEqual(["/scripts/smoke.js"]);
    expect(run.args.join(" ")).not.toContain(":/out");
    expect(run.env.BASE_URL).toBe("https://staging.example");
  });

  it("[P2-16] a local k6 gets absolute file paths and runs the script given", () => {
    const run = k6Invocation(
      true,
      { ...env, LOAD_TOKENS_FILE: "tokens.json" },
      "/repo/tests/load/launch.js",
    );
    expect(run).toMatchObject({ cmd: "k6", args: ["run", "/repo/tests/load/launch.js"] });
    expect(run.env.LOAD_TOKENS_FILE).toBe(path.resolve("tokens.json"));
  });
});
