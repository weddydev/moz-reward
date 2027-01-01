/**
 * Pure parts of the rebuild-and-restore rehearsal (P5-12 step K; scripts/rehearsal.ts runs it): arguments, the
 * phase clock, RTO/RPO, the host constants a rehearsal with generated data swaps, and the duplicate-mail verdict.
 */
import { parseZonedTime } from "../../src/lib/zoned-time";

/** P5-12 criterion 1, ARCHITECTURE §9. */
export const RTO_MS = 2 * 60 * 60_000;
export const RPO_MS = 5 * 60_000;
/** RUNBOOK §6: replay from this long before the restore point. */
export const REPLAY_MARGIN_MS = 10 * 60_000;

/** `generated`: an old host is built, filled, backed up and cut off first. `staging`: staging's real backups. */
export type Source = "generated" | "staging";

export interface RehearsalArgs {
  source: Source;
  /** The commit whose image and infra/ are used (default: HEAD, resolved by the caller). */
  sha?: string;
  keyFile?: string;
  target?: Date;
  /**
   * The app secrets of the environment the backups came from (KEY=value lines; `staging` needs them: the restored
   * demo accounts' passwords derive from AUTH_SECRET, and the release signs in as one). Generated data: made up.
   */
  secretsFile?: string;
  keep: boolean;
}

export function parseRehearsalArgs(argv: string[], now: Date = new Date()): RehearsalArgs {
  const out: RehearsalArgs = { source: "generated", keep: false };
  let targetArg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (!value) throw new Error(`${String(arg)} needs a value`);
      return value;
    };
    if (arg === "--source") {
      const v = next();
      if (v !== "generated" && v !== "staging")
        throw new Error("--source must be generated or staging");
      out.source = v;
    } else if (arg === "--sha") {
      out.sha = next();
      if (!/^[0-9a-f]{40}$/.test(out.sha)) throw new Error("--sha must be a full commit SHA");
    } else if (arg === "--key-file") out.keyFile = next();
    else if (arg === "--target-time") targetArg = next();
    else if (arg === "--secrets-file") out.secretsFile = next();
    else if (arg === "--keep") out.keep = true;
    else throw new Error(`unknown argument ${String(arg)}`);
  }
  if (out.source === "generated") {
    if (out.keyFile ?? targetArg ?? out.secretsFile)
      throw new Error("--key-file, --target-time and --secrets-file go with --source staging");
    return out;
  }
  if (!out.keyFile) throw new Error("--source staging needs --key-file <private key .asc, or ->");
  if (!out.secretsFile)
    throw new Error(
      "--source staging needs --secrets-file <staging's app secrets, KEY=value lines>",
    );
  const t = parseZonedTime("--target-time", targetArg, now);
  if (!t.ok) throw new Error(t.error);
  out.target = t.at;
  return out;
}

export interface Phase {
  name: string;
  ms: number;
  /** Counts towards RTO: everything between "a bare server exists" being asked for and the green smoke check. */
  rto: boolean;
}

export const rtoMs = (phases: Phase[]): number =>
  phases.filter((p) => p.rto).reduce((sum, p) => sum + p.ms, 0);

export const duration = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${String(s)} s` : `${String(Math.floor(s / 60))} min ${String(s % 60)} s`;
};

/** One line per phase, then RTO and RPO against their targets. `rpo` null: not measured in this run. */
export function report(phases: Phase[], rpo: number | null): { lines: string[]; ok: boolean } {
  const width = Math.max(...phases.map((p) => p.name.length), 0);
  const rto = rtoMs(phases);
  const verdict = (ok: boolean) => (ok ? "PASS" : "FAIL");
  const lines = phases.map(
    (p) => `${p.name.padEnd(width)}  ${duration(p.ms)}${p.rto ? "" : "  (outside RTO)"}`,
  );
  lines.push(`RTO ${duration(rto)} (target ${duration(RTO_MS)}): ${verdict(rto <= RTO_MS)}`);
  lines.push(
    rpo === null
      ? "RPO not measured"
      : `RPO ${duration(rpo)} (target ${duration(RPO_MS)}): ${verdict(rpo <= RPO_MS)}`,
  );
  return { lines, ok: rto <= RTO_MS && rpo !== null && rpo <= RPO_MS };
}

/**
 * Replaces the value of one `NAME=…` (or `readonly NAME=…`) line of a host script. Only the rehearsal's own copy of
 * infra/ is changed, to its throwaway key and local storage; exactly one line must match, so a renamed constant
 * fails the run rather than leaving the real key or bucket in place.
 */
export function swapConstant(script: string, name: string, value: string): string {
  if (/['\n]/.test(value)) throw new Error(`${name}: value can't be quoted`);
  let found = 0;
  const lines = script.split("\n").map((line) => {
    const left = [name, `readonly ${name}`].find((l) => line.startsWith(`${l}=`));
    if (left === undefined) return line;
    found++;
    return `${left}='${value}'`;
  });
  if (found !== 1) throw new Error(`${name}: expected one line, found ${String(found)}`);
  return lines.join("\n");
}

/** A connector token shaped like Cloudflare's, for a tunnel that doesn't exist (P5-12 step F, R11). */
export const DUMMY_TUNNEL_TOKEN = Buffer.from(
  JSON.stringify({ a: "0".repeat(32), t: "00000000-0000-4000-8000-000000000000", s: "ZHVtbXk=" }),
).toString("base64");

/**
 * staging.yml for a machine that can't reach Cloudflare: the Tunnel's container runs a cloudflared command that needs no
 * network and counts as healthy, so the release under test goes on with everything else. Exactly its command and its
 * healthcheck change; a commit from before staging had a Tunnel comes back as it is.
 */
export function standInTunnel(compose: string): string {
  if (!/^ {2}cloudflared:$/m.test(compose)) return compose;
  // `line` is global, so every match is counted and exactly one is allowed.
  const swap = (text: string, line: RegExp, value: string): string => {
    let found = 0;
    const out = text.replace(line, () => {
      found++;
      return value;
    });
    if (found !== 1)
      throw new Error(`staging.yml's Tunnel: expected one line, found ${String(found)}`);
    return out;
  };
  return swap(
    swap(
      compose,
      /^ {4}command:\s+\["tunnel", .*\]$/gm,
      '    command: ["access", "tcp", "--hostname", "rehearsal.invalid", "--url", "127.0.0.1:2000"]',
    ),
    /^ {6}test: \["CMD", "cloudflared", .*\]$/gm,
    '      test: ["CMD", "cloudflared", "version"]',
  );
}

/**
 * True when none of a release's Compose files publishes a port (staging since release 2). moz-deploy takes such a release
 * only while the origin firewall is closed; this counts `ports:` as its release_ports does.
 */
export const publishesNoPort = (...compose: string[]): boolean =>
  !compose.some((text) => /(^|[{,\s"'])ports["']?\s*:/m.test(text.replace(/^\s*#.*$/gm, "")));

/** An anchored bash regex that matches exactly this URL. */
export const exactRegex = (url: string): string =>
  `^${url.replace(/[.\\+*?()[\]{}|^$]/g, "\\$&")}$`;

export const PROBES = { done: 20, lost: 240, late: 20 } as const;
export type ProbeKind = keyof typeof PROBES;

/** How many mails carry each probe (`"probe": "lost-17"` in an ops-alert mail's detail). */
export function tallyProbes(mails: string[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const text of mails) {
    const id = /"probe":\s*"((?:done|lost|late)-\d+)"/.exec(text)?.[1];
    if (id) seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  return seen;
}

/** Every probe of these kinds was mailed exactly once; returns what is missing or doubled. */
export function probeProblems(seen: Map<string, number>, kinds: ProbeKind[]): string[] {
  const problems: string[] = [];
  for (const kind of kinds) {
    for (let i = 1; i <= PROBES[kind]; i++) {
      const n = seen.get(`${kind}-${String(i)}`) ?? 0;
      if (n !== 1) problems.push(`${kind}-${String(i)} mailed ${String(n)} times`);
    }
  }
  return problems;
}

/** What a restored database must show compared with the source at the chosen point. */
export interface Snapshot {
  ticks: number;
  /** Newest tick's commit time. */
  lastTick: string | null;
  done: number;
  lost: number;
  late: number;
  users: number;
  memberships: number;
  /** md5 over the ordered ids of both tables. */
  ids: string;
}

/** How much was lost: from the newest commit in the archive to the moment the host was lost. */
export function rpoMs(newest: string | null | undefined, lostAt: Date): number {
  if (!newest)
    throw new Error("no commit in the archive after the base backup: the RPO can't be read");
  return lostAt.getTime() - new Date(newest).getTime();
}

export function restoreProblems(atPoint: Snapshot, restored: Snapshot, point: Date): string[] {
  const problems: string[] = [];
  for (const key of ["done", "lost", "users", "memberships", "ids"] as const) {
    if (atPoint[key] !== restored[key])
      problems.push(`${key}: ${String(restored[key])}, at the point ${String(atPoint[key])}`);
  }
  if (restored.late !== 0) problems.push(`${String(restored.late)} rows from after the point`);
  // The snapshot is read just before the point, so ticks may have gone on for a moment.
  if (restored.ticks < atPoint.ticks)
    problems.push(`${String(restored.ticks)} ticks, at least ${String(atPoint.ticks)} expected`);
  const last = restored.lastTick === null ? NaN : new Date(restored.lastTick).getTime();
  // recovery_target_inclusive stops after the first commit past the target: one tick (1 s) of slack.
  if (!(last <= point.getTime() + 1_500))
    problems.push(`the newest tick (${String(restored.lastTick)}) is after the point`);
  return problems;
}

/** KEY=value lines (a dotenv subset: no quotes, no expansion); errors name keys, never values. All of `names`. */
export function parseSecrets(text: string, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Z][A-Z0-9_]*)=(\S+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error("the secrets file has a line that is not KEY=value");
    if (!names.includes(m[1])) throw new Error(`${m[1]} is not a secret the rehearsal uses`);
    out[m[1]] = m[2];
  }
  const missing = names.filter((n) => !out[n]);
  if (missing.length) throw new Error(`the secrets file has no ${missing.join(", ")}`);
  return out;
}
