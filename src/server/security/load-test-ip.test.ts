import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOAD_TEST_SCOPES,
  isPublicIpv4,
  loadTestActive,
  loadTestExempt,
  parseLoadTestUntil,
} from "./load-test-ip";

const IP = "81.2.69.160";
const NOW = Date.parse("2026-12-07T12:00:00Z");
const staging = { APP_ENV: "staging", LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: NOW + 3_600_000 };

describe("[P2-16] load-test IP helpers (step N, F1)", () => {
  it("[P2-16] accepts exactly one public IPv4 in strict dotted-quad form", () => {
    for (const ok of [IP, "8.8.8.8", "1.1.1.1", "223.255.255.255", "100.128.0.1", "172.32.0.1"])
      expect(isPublicIpv4(ok), ok).toBe(true);
    for (const bad of [
      "",
      " 81.2.69.160",
      "81.2.69.160 ",
      "081.2.69.160",
      "81.2.69",
      "81.2.69.160.1",
      "81.2.69.256",
      "81.2.69.160/32",
      "81.2.69.160,8.8.8.8",
      "::ffff:81.2.69.160",
      "2001:4860:4860::8888",
      "local",
      "unknown",
    ])
      expect(isPublicIpv4(bad), bad).toBe(false);
  });

  it("[P2-16] refuses every private, shared, loopback, link-local, documentation, multicast and reserved range", () => {
    for (const bad of [
      "0.1.2.3",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "169.254.1.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.8",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.7",
      "203.0.113.7",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ])
      expect(isPublicIpv4(bad), bad).toBe(false);
  });

  it("[P2-16] UNTIL must be ISO-8601 with an explicit zone and a real calendar instant", () => {
    expect(parseLoadTestUntil("2026-12-07T18:00:00Z")).toBe(Date.parse("2026-12-07T18:00:00Z"));
    expect(parseLoadTestUntil("2026-12-07T23:30:00+05:30")).toBe(
      Date.parse("2026-12-07T18:00:00Z"),
    );
    expect(parseLoadTestUntil("2026-12-07T18:00Z")).toBe(Date.parse("2026-12-07T18:00:00Z"));
    for (const bad of [
      "",
      "2026-12-07T18:00:00",
      "2026-12-07 18:00:00Z",
      "2026-02-30T10:00:00Z",
      "2026-12-07T24:00:00Z",
      "2026-12-07T18:60:00Z",
      "2026-12-07T18:00:00+15:00",
      "1765130400000",
      "tomorrow",
    ])
      expect(parseLoadTestUntil(bad), bad).toBeNull();
  });

  it("[P2-16] active only on staging, with both values, before UNTIL (checked per call)", () => {
    expect(loadTestActive(staging, NOW)).toBe(true);
    expect(loadTestActive(staging, staging.LOAD_TEST_UNTIL)).toBe(false);
    expect(loadTestActive(staging, staging.LOAD_TEST_UNTIL + 1)).toBe(false);
    for (const APP_ENV of ["production", "local", "test"])
      expect(loadTestActive({ ...staging, APP_ENV }, NOW), APP_ENV).toBe(false);
    expect(loadTestActive({ ...staging, LOAD_TEST_IP: undefined }, NOW)).toBe(false);
    expect(loadTestActive({ ...staging, LOAD_TEST_UNTIL: undefined }, NOW)).toBe(false);
  });

  it("[P2-16] exempts only the exact IP on the allowlisted public-read scopes", () => {
    for (const scope of LOAD_TEST_SCOPES)
      expect(loadTestExempt(staging, scope, IP, NOW)).toBe(true);
    expect([...LOAD_TEST_SCOPES].sort()).toEqual([
      "market-pages",
      "member-qr",
      "offers-pages",
      "shop-lookup",
      "sse",
    ]);
    for (const scope of [
      "auth",
      "magic-link",
      "staff-login",
      "registration",
      "action:requestPoints",
      "kit-pdf",
      "sentry-tunnel",
    ])
      expect(loadTestExempt(staging, scope, IP, NOW), scope).toBe(false);
    for (const ip of ["8.8.8.8", "local", "unknown", `::ffff:${IP}`, ` ${IP}`])
      expect(loadTestExempt(staging, "shop-lookup", ip, NOW), ip).toBe(false);
  });
});

describe("[P4-10] the Market's pages join the exemption (FOLLOWUPS L300; criterion 3 k6 on staging)", () => {
  it("[P4-10] market-pages is exempt for the exact IP; the reveal, game and report limits never are", () => {
    expect(loadTestExempt(staging, "market-pages", IP, NOW)).toBe(true);
    expect(loadTestExempt(staging, "market-pages", "8.8.8.8", NOW)).toBe(false);
    expect(loadTestExempt({ ...staging, APP_ENV: "production" }, "market-pages", IP, NOW)).toBe(
      false,
    );
    // The reveal's per-IP limits guard sellers' numbers (scraping): a load run meets them as refusals.
    for (const scope of [
      "market.reveal-ip",
      "market.reveal",
      "listing-preview",
      "action:game.start",
      "action:game.submit",
      "moderation-report",
    ])
      expect(loadTestExempt(staging, scope, IP, NOW), scope).toBe(false);
  });
});

describe("[P2-16] exemptible scopes are fail-open public reads (design check 7 Dec, point 6)", () => {
  const root = path.resolve(import.meta.dirname, "..", "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory()
        ? files(path.join(dir, d.name))
        : /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name)
          ? [path.join(dir, d.name)]
          : [],
    );
  const sources = files(root).map((f) => ({ f, text: readFileSync(f, "utf8") }));

  it('[P2-16] each scope has one limiter call site, outside /api/auth, with onError: "open"', () => {
    for (const scope of LOAD_TEST_SCOPES) {
      const sites = sources.filter(({ text }) =>
        new RegExp(`(ipLimit|checkPublicPage)\\("${scope}"`).test(text),
      );
      expect(
        sites.map((s) => path.relative(root, s.f)),
        scope,
      ).toHaveLength(1);
      for (const { f, text } of sites) {
        expect(f, scope).not.toMatch(/api[\\/]auth/);
        expect(text, scope).toMatch(/onError: "open"/);
        expect(text, scope).not.toMatch(/onError: "closed"/);
      }
    }
  });
});
