import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * COMPLIANCE §2.3 (P5-06 criterion 4, C-41): the processor register matches the providers in use. Every
 * outside host the code, scripts, infrastructure or workflows talk to (or send the person's browser to)
 * maps to a party named in `docs/compliance/PROCESSOR_REGISTER.md`; a new host fails here until it is
 * mapped, so "a task that adds a provider adds its row in the same commit" is checked, not remembered.
 */
const ROOT = process.cwd();
const REGISTER = "docs/compliance/PROCESSOR_REGISTER.md";

/** Outside host (suffix) → the party's name as the register writes it. */
const PARTIES: [RegExp, string][] = [
  [/(^|\.)backblazeb2\.com$/, "Backblaze B2"],
  [/(^|\.)r2\.cloudflarestorage\.com$/, "Cloudflare R2"],
  [/^challenges\.cloudflare\.com$/, "Cloudflare Turnstile"],
  [/^api\.resend\.com$/, "Resend"],
  [/^api\.brevo\.com$/, "Brevo"],
  [/^api\.mailjet\.com$/, "Mailjet"],
  [/(^|\.)sentry\.io$/, "Sentry"],
  [/^api\.postcodes\.io$/, "postcodes.io"],
  [/(^|\.)openstreetmap\.org$/, "OpenStreetMap"],
  [/^api\.pwnedpasswords\.com$/, "Have I Been Pwned"],
  [
    /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/,
    "Browser push services",
  ],
  [/^(www\.google\.(com|co\.uk)|maps\.google\.com)$/, "Google Maps"],
  [/^search\.google\.com$/, "Google (review link)"],
  [/^github\.com$/, "GitHub"],
  [/^(api|www)\.cloudflare\.com$/, "Cloudflare (DNS"], // the origin firewall reads Cloudflare's IP list
  [/^api\.uptimerobot\.com$/, "UptimeRobot"], // P5-12: the hourly monitor count (read-only key)
  [/^wa\.me$/, "Shops' social links"],
  [/^(www\.|m\.)?(facebook|instagram|tiktok)\.com$|^(x|twitter)\.com$/, "Shops' social links"],
];

/** Not a party: our own domains, XML namespaces, OS and Docker package mirrors, help and placeholder links. */
const NOT_A_PARTY =
  /(^|\.)mozrewards\.(com|co\.uk)$|^staging-mozrewards\.com$|^www\.w3\.org$|^ns\.adobe\.com$|ubuntu\.com$|^download\.docker\.com$|^(developers|play)\.google\.com$|^brewandbloom\.co\.uk$|^(www\.)?example\.(com|org)$|\.invalid$|^localhost$|^\d+\.\d+\.\d+\.\d+$/;

const SCAN = ["src", "scripts", "infra", ".github"];
const FILES = /\.(ts|tsx|mjs|js|ya?ml|sh|conf|sql)$|Caddyfile|Dockerfile/;

function hosts(): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of SCAN)
    for (const f of readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })) {
      const path = `${dir}/${f.split("\\").join("/")}`;
      // Host scripts in infra/ have no extension (moz-backup, moz-deploy).
      const wanted = FILES.test(path) || (dir === "infra" && !/\.\w+$/.test(path));
      if (!wanted || /\.(test|spec)\.\w+$|\/testing\/|node_modules/.test(path)) continue;
      let text: string;
      try {
        text = readFileSync(join(ROOT, path), "utf8");
      } catch {
        continue; // a folder
      }
      for (const [, host] of text.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi))
        if (host && !found.has(host.toLowerCase())) found.set(host.toLowerCase(), path);
    }
  return found;
}

/** "host (file)" for each outside host with no party, and "party" for each mapped party the register lacks. */
export function gaps(found: Map<string, string>, register: string): string[] {
  const out: string[] = [];
  for (const [host, file] of found) {
    if (NOT_A_PARTY.test(host)) continue;
    const party = PARTIES.find(([re]) => re.test(host))?.[1];
    if (!party) out.push(`${host} (${file}): no party mapped`);
    else if (!register.includes(party)) out.push(`${party}: not in the register`);
  }
  return [...new Set(out)].sort();
}

describe("[P5-06] the processor register matches the providers in use (COMPLIANCE §2.3)", () => {
  const register = readFileSync(join(ROOT, REGISTER), "utf8");

  it("[P5-06] the check sees a new host and a party missing from the register (red first)", () => {
    expect(gaps(new Map([["api.stripe.com", "src/x.ts"]]), register)).toEqual([
      "api.stripe.com (src/x.ts): no party mapped",
    ]);
    expect(gaps(new Map([["api.resend.com", "src/x.ts"]]), "# no rows")).toEqual([
      "Resend: not in the register",
    ]);
  });

  it("[P5-06] every outside host maps to a party named in the register", () => {
    const found = hosts();
    expect(found.size).toBeGreaterThan(10);
    expect(found.has("s3.eu-central-003.backblazeb2.com")).toBe(true);
    expect(gaps(found, register)).toEqual([]);
  });

  it("[P5-06] the providers configured outside code are in the register too", () => {
    // Host, edge, monitoring and dependency updates: chosen in config and accounts, not by a URL in code.
    for (const party of [
      "Hostinger",
      "Cloudflare (DNS",
      "UptimeRobot",
      "Renovate",
      "Google (sign-in with Google)",
      "Umami",
    ])
      expect(register, party).toContain(party);
  });
});
