import { describe, expect, it } from "vitest";
import { containerArgs, forwarderScript, serverListening, storagePort } from "./e2e-linux";
import { BROWSER_LANGUAGE, chromiumLanguageUse } from "../tests/e2e/support/server-env";

describe("[PD-03] pnpm e2e:linux waits for the Playwright server itself, not Docker's port", () => {
  it("[PD-03] not ready while npx is still installing, though Docker already maps the port", () => {
    expect(serverListening("")).toBe(false);
    expect(
      serverListening("npm warn exec The following package was not found and will be installed\n"),
    ).toBe(false);
  });

  it("[PD-03] ready once run-server logs its WebSocket address", () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- sample run-server log text, not a connection
    expect(serverListening("npm warn exec …\nListening on ws://0.0.0.0:3105/\n")).toBe(true);
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- sample run-server log text, not a connection
    expect(serverListening("Listening on ws://localhost:3105/")).toBe(true);
  });

  it("[PD-03] another 'Listening on' (e.g. an http dashboard) is not the WebSocket server", () => {
    expect(serverListening("Listening on http://0.0.0.0:9323")).toBe(false);
  });

  it("[PD-03] the container runs the pinned version only", () => {
    expect(containerArgs("1.65.0")).toContain("mcr.microsoft.com/playwright:v1.65.0-noble");
    expect(() => containerArgs("1.65.0; rm -rf /")).toThrow(/unexpected Playwright version/);
  });

  it("[PD-03] the container's browsers run in UK English (native date and time inputs as dd/mm/yyyy, 24h)", () => {
    const args = containerArgs("1.65.0");
    expect(args[args.indexOf(`LANGUAGE=${BROWSER_LANGUAGE}`) - 1]).toBe("-e");
    expect(BROWSER_LANGUAGE).toBe("en_GB");
  });

  it("[PD-03] local Chromium projects get the UK language in their own launch env; nothing is set for every browser (KI-361)", () => {
    const use = chromiumLanguageUse({ remote: false, env: { PATH: "/bin" } });
    expect(use.launchOptions?.env).toEqual({ PATH: "/bin", LANGUAGE: BROWSER_LANGUAGE });
    // Through the container's browser server the launch env can't be set per browser: the container sets it.
    expect(chromiumLanguageUse({ remote: true, env: { PATH: "/bin" } })).toEqual({});
  });
});

describe("[P2-05] the Linux browsers reach local storage for presigned uploads (KI-125)", () => {
  it("[P2-05] a localhost S3 endpoint's port is forwarded; anything else is not", () => {
    expect(storagePort("http://localhost:9000")).toBe(9000);
    expect(storagePort("http://127.0.0.1:9100")).toBe(9100);
    expect(storagePort("https://abc.r2.cloudflarestorage.com")).toBeNull();
    expect(storagePort("not a url")).toBeNull();
    expect(storagePort("")).toBeNull();
  });

  it("[P2-05] the container forwards the app port and the storage port", () => {
    const both = forwarderScript(3100, 9000);
    expect(both).toContain("listenPort: 3100");
    expect(both).toContain(
      'listenPort: 9000, upstreamHost: "host.docker.internal", upstreamPort: 9000',
    );
    expect(forwarderScript(3100, null)).not.toContain("listenPort: 9000");
  });
});
