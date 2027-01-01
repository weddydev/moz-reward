import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { findBash } from "./lib/find-bash";
import {
  DUMMY_TUNNEL_TOKEN,
  duration,
  exactRegex,
  parseRehearsalArgs,
  parseSecrets,
  type Phase,
  probeProblems,
  PROBES,
  publishesNoPort,
  report,
  restoreProblems,
  RPO_MS,
  rpoMs,
  RTO_MS,
  type Snapshot,
  standInTunnel,
  swapConstant,
  tallyProbes,
} from "./lib/rehearsal";

const root = path.resolve(import.meta.dirname, "..");
const now = new Date("2026-12-23T03:00:00Z");
const SHA = "a".repeat(40);

describe("[P5-12] rehearsal arguments", () => {
  it("[P5-12] defaults to generated data and takes nothing that belongs to a real backup", () => {
    expect(parseRehearsalArgs([], now)).toEqual({ source: "generated", keep: false });
    expect(parseRehearsalArgs(["--sha", SHA, "--keep"], now)).toEqual({ source: "generated", keep: true, sha: SHA }); // prettier-ignore
    for (const extra of [
      ["--key-file", "-"],
      ["--target-time", "2026-12-23T02:00:00Z"],
      ["--secrets-file", "x"],
    ])
      // prettier-ignore
      expect(() => parseRehearsalArgs(extra, now)).toThrow(/go with --source staging/);
  });

  it("[P5-12] a real backup needs the key and a past point with a zone", () => {
    const real = ["--source", "staging", "--key-file", "-", "--secrets-file", "s"];
    expect(parseRehearsalArgs([...real, "--target-time", "2026-12-23T02:00:00Z"], now)).toMatchObject({
      source: "staging",
      keyFile: "-",
      target: new Date("2026-12-23T02:00:00Z"),
    }); // prettier-ignore
    expect(() => parseRehearsalArgs(["--source", "staging"], now)).toThrow(/--key-file/);
    expect(() => parseRehearsalArgs(real, now)).toThrow(/--target-time/);
    // The demo accounts' passwords come from AUTH_SECRET, and the release checks one of them at its end.
    expect(() => parseRehearsalArgs(real.slice(0, 4), now)).toThrow(/--secrets-file/);
    expect(() => parseRehearsalArgs([...real, "--target-time", "2026-12-23T02:00:00"], now)).toThrow(/zone/); // prettier-ignore
    expect(() => parseRehearsalArgs([...real, "--target-time", "2026-12-24T02:00:00Z"], now)).toThrow(/future/); // prettier-ignore
  });

  it("[P5-12] refuses production, short SHAs, missing values and unknown flags", () => {
    expect(() => parseRehearsalArgs(["--source", "production"], now)).toThrow(
      /generated or staging/,
    );
    expect(() => parseRehearsalArgs(["--sha", "abc123"], now)).toThrow(/full commit SHA/);
    expect(() => parseRehearsalArgs(["--sha"], now)).toThrow(/needs a value/);
    expect(() => parseRehearsalArgs(["--force"], now)).toThrow(/unknown argument/);
  });
});

describe("[P5-12] RTO and RPO", () => {
  const phase = (ms: number, rto = true): Phase => ({ name: "x", ms, rto });
  it("[P5-12] counts only the phases that belong to the RTO", () => {
    const r = report([phase(60_000), phase(3_600_000, false), phase(30_000)], 45_000);
    expect(r.ok).toBe(true);
    expect(r.lines.at(-2)).toBe("RTO 1 min 30 s (target 120 min 0 s): PASS");
    expect(r.lines.at(-1)).toBe("RPO 45 s (target 5 min 0 s): PASS");
    expect(r.lines[1]).toContain("(outside RTO)");
  });
  it("[P5-12] passes exactly at both limits, fails one millisecond over, and never passes unmeasured", () => {
    expect(report([phase(RTO_MS)], RPO_MS).ok).toBe(true);
    expect(report([phase(RTO_MS + 1)], RPO_MS).ok).toBe(false);
    expect(report([phase(RTO_MS)], RPO_MS + 1).ok).toBe(false);
    expect(report([phase(1)], null)).toMatchObject({ ok: false });
  });
  it("[P5-12] prints seconds and minutes", () => {
    expect([duration(999), duration(59_400), duration(60_000), duration(3_725_000)]).toEqual([
      "1 s",
      "59 s",
      "1 min 0 s",
      "62 min 5 s",
    ]);
  });
});

describe("[P5-12] the rehearsal's copy of the host scripts", () => {
  const read = (f: string) => readFileSync(path.join(root, "infra", "host", f), "utf8");
  const FPR = "0123456789ABCDEF0123456789ABCDEF01234567";
  const URL = "http://192.168.5.2:19000";

  it("[P5-12] swaps the pinned key and the endpoint's shape in the real scripts, and nothing else", () => {
    for (const [file, key] of [
      ["moz-backup", "PUBKEY_FPR"],
      ["moz-deploy", "BACKUP_KEY_FPR"],
    ] as const) {
      const before = read(file);
      const after = swapConstant(swapConstant(before, key, FPR), "R2_ENDPOINT_RE", exactRegex(URL));
      const old = before.split("\n");
      const changed = after.split("\n").filter((line, i) => line !== old[i]);
      expect(changed).toHaveLength(2);
      expect(changed.join("\n")).toContain(`${key}='${FPR}'`);
      expect(after).not.toMatch(/^(readonly )?\w*FPR=1D1D/m);
    }
  });

  it("[P5-12] the Tunnel's stand-in changes its command and healthcheck in the real staging.yml, nothing else (step F)", () => {
    type File = { services: Record<string, Record<string, unknown>> };
    const compose = readFileSync(path.join(root, "infra", "compose", "staging.yml"), "utf8");
    const [before, after] = [compose, standInTunnel(compose)].map((text) => parse(text) as File);
    const strip = (f?: File): unknown => {
      const { command, healthcheck, ...tunnel } = f?.services.cloudflared ?? {};
      expect([command, healthcheck].every(Boolean)).toBe(true);
      return { ...f, services: { ...f?.services, cloudflared: tunnel } };
    };
    expect(strip(after)).toEqual(strip(before));
    expect(after?.services.cloudflared?.command).not.toEqual(before?.services.cloudflared?.command);
    const old = compose.replace("\n  cloudflared:\n", "\n  other:\n");
    expect(standInTunnel(old)).toBe(old);
    expect(() => standInTunnel(compose.replace(/^ {4}command:\s+\["tunnel".*$/m, ""))).toThrow(
      /expected one line, found 0/,
    );
  });

  it("[P5-12] closes the origin firewall before a release that publishes no port, and only then (step F, release 2)", () => {
    const at = (f: string) => path.join(root, "infra", "compose", f);
    const files = ["compose.yml", "staging.yml"].map((f) => readFileSync(at(f), "utf8"));
    expect(publishesNoPort(...files)).toBe(true);
    // moz-deploy reads the same files the same way: it refuses this release while the firewall is open.
    const script = 'source "$1"; release_dir() { echo "$ROOT_DIR"; }; release_ports staging x';
    const r = spawnSync(findBash(), ["-c", script, "_", path.join(root, "infra", "host", "moz-deploy")], {
      encoding: "utf8",
      env: { ...process.env, ROOT_DIR: root },
    }); // prettier-ignore
    expect(r.stdout.trim()).toBe("none");
    // An older commit (--sha) that still publishes 443 keeps the firewall as it was; a comment is no port.
    const open = '  caddy:\n    ports:\n      - "0.0.0.0:443:443/tcp"\n';
    expect(publishesNoPort(files[0] ?? "", open)).toBe(false);
    expect(publishesNoPort("  caddy:\n    # ports: none\n")).toBe(true);

    const source = readFileSync(path.join(root, "scripts", "rehearsal.ts"), "utf8");
    const release = /^ {2}release\(\): void \{\n[\s\S]*?^ {2}\}\n/m.exec(source)?.[0] ?? "";
    const close = release.indexOf("this.closeOrigin()");
    expect(close).toBeGreaterThan(-1);
    expect(close).toBeLessThan(release.indexOf("`release ${ENV} ${this.sha}`"));
    expect(source).toContain('this.root("/usr/local/sbin/moz-origin-firewall close")');
  });

  it("[P5-12] moz-deploy takes the rehearsal's dummy Tunnel token (step F, R11)", () => {
    const helper = path.join(root, "infra", "host", "moz-deploy");
    const r = spawnSync(
      findBash(),
      ["-c", 'source "$1"; tunnel_id "$2"', "_", helper, DUMMY_TUNNEL_TOKEN],
      { encoding: "utf8" },
    );
    expect(r.stdout.trim()).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("[P5-12] fails when a constant was renamed or appears twice", () => {
    expect(() => swapConstant("A=1\n", "B", "x")).toThrow(/expected one line, found 0/);
    expect(() => swapConstant("A=1\nreadonly A=2\n", "A", "x")).toThrow(/found 2/);
    expect(() => swapConstant("A=1\n", "A", "it's")).toThrow(/quoted/);
  });

  it("[P5-12] the endpoint regex matches that URL alone, as bash reads it", () => {
    const matches = (url: string) =>
      spawnSync(findBash(), ["-c", `re='${exactRegex(URL)}'; [[ $1 =~ $re ]]`, "_", url]).status === 0; // prettier-ignore
    expect(matches(URL)).toBe(true);
    for (const other of [
      "http://192x168.5.2:19000",
      `${URL}0`,
      `x${URL}`,
      "https://" + "a".repeat(32) + ".r2.cloudflarestorage.com",
    ])
      // prettier-ignore
      expect(matches(other)).toBe(false);
  });
});

describe("[P5-12] no duplicate side effects", () => {
  const mail = (id: string) => `Alert: error.unexpected\n{\n  "probe": "${id}"\n}`;
  const all = (kind: keyof typeof PROBES) =>
    Array.from({ length: PROBES[kind] }, (_, i) => mail(`${kind}-${String(i + 1)}`));

  it("[P5-12] passes when every probe was mailed exactly once, whatever else was sent", () => {
    const seen = tallyProbes([...all("done"), ...all("lost"), "Sign in to Moz Rewards"]);
    expect(probeProblems(seen, ["done", "lost"])).toEqual([]);
  });
  it("[P5-12] names a doubled and a missing mail", () => {
    const seen = tallyProbes([...all("done"), mail("done-3"), ...all("lost").slice(1)]);
    expect(probeProblems(seen, ["done", "lost"])).toEqual([
      "done-3 mailed 2 times",
      "lost-1 mailed 0 times",
    ]);
  });
});

describe("[P5-12] the restored rows against the source at the point", () => {
  const point = new Date("2026-12-23T02:00:00Z");
  const at: Snapshot = {
    ticks: 30,
    lastTick: "2026-12-23T01:59:58.5Z",
    done: 20,
    lost: 240,
    late: 0,
    users: 9,
    memberships: 4,
    ids: "x",
  };
  it("[P5-12] accepts the rows up to the point, and the one commit replay stops after", () => {
    expect(restoreProblems(at, { ...at, ticks: 32, lastTick: "2026-12-23T02:00:01Z" }, point)).toEqual([]); // prettier-ignore
  });
  it("[P5-12] refuses rows from after the point, lost rows, changed ids and an empty restore", () => {
    expect(restoreProblems(at, { ...at, late: 1 }, point)).toHaveLength(1);
    expect(restoreProblems(at, { ...at, lastTick: "2026-12-23T02:00:05Z" }, point)).toHaveLength(1);
    expect(restoreProblems(at, { ...at, ticks: 29 }, point)).toHaveLength(1);
    expect(restoreProblems(at, { ...at, users: 8, ids: "y" }, point)).toHaveLength(2);
    expect(restoreProblems(at, { ...at, lastTick: null }, point)).toHaveLength(1);
  });
});

describe("[P5-12] the app secrets file", () => {
  const allowed = ["AUTH_SECRET", "DATA_ENCRYPTION_KEY"];
  it("[P5-12] reads KEY=value lines and names keys, never values, in errors", () => {
    const both = { AUTH_SECRET: "abc=", DATA_ENCRYPTION_KEY: "d" };
    expect(parseSecrets("# staging\nAUTH_SECRET=abc=\n\nDATA_ENCRYPTION_KEY=d\n", allowed)).toEqual(both); // prettier-ignore
    expect(() => parseSecrets("AUTH_SECRET=abc", allowed)).toThrow(/^the secrets file has no DATA_ENCRYPTION_KEY$/); // prettier-ignore
    expect(() => parseSecrets("EMAIL_API_KEY=re_secret", allowed)).toThrow(/^EMAIL_API_KEY is not a secret the rehearsal uses$/); // prettier-ignore
    expect(() => parseSecrets("just a secret", allowed)).toThrow(/^the secrets file has a line that is not KEY=value$/); // prettier-ignore
  });
});

describe("[P5-12] the rehearsal host is cut off from everything but its stand-ins", () => {
  const script = readFileSync(path.join(root, "infra", "rehearsal", "isolate.sh"), "utf8");
  it("[P5-12] containers may reach only the laptop's stand-in ports and each other; the VPS is blocked", () => {
    expect(script).toContain("72.61.17.208");
    expect(script).toMatch(/-A MOZ-REHEARSAL -j DROP/);
    expect(script).toMatch(/ip6tables/);
  });
  it("[P5-12] nothing from the laptop is mounted or forwarded into the machine", () => {
    const yaml = readFileSync(path.join(root, "infra", "rehearsal", "lima.yaml"), "utf8");
    expect(yaml).toMatch(/^mounts: \[\]$/m);
    expect(yaml).toMatch(/^ {2}loadDotSSHPubKeys: false$/m);
    expect(yaml).toMatch(/^ {4}ignore: true$/m);
  });
});

describe("[P5-14] the rehearsal's RPO", () => {
  it("[P5-14] counts from the newest archived commit; without one it is an error, never a figure", () => {
    const lostAt = new Date("2026-12-23T02:00:30Z");
    expect(rpoMs("2026-12-23T02:00:00Z", lostAt)).toBe(30_000);
    for (const none of [null, undefined, ""])
      expect(() => rpoMs(none, lostAt)).toThrow(/no commit in the archive/);
  });
});
