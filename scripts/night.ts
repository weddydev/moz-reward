/**
 * `pnpm night` — the unattended night run (docs/plans/night-mode.md, human-approved 3 Dec 2026).
 *
 * Claude can't `/clear` its own session and a session stops dead at the usage limit, so the night is
 * driven from outside: one fresh headless `claude -p "/night"` session per stretch of work (a fresh
 * session = `/clear` + `/resume`). Each session works under `.claude/commands/night.md`, checkpoints,
 * writes `.night/status` and exits; this driver then starts the next one, sleeps through a usage limit
 * until its reset and resumes the interrupted session, and ends the night with a `/night handoff`
 * session at the soft stop (07:30 by default; work in hand may run to the hard stop, +20 min).
 *
 * Stop early: Ctrl+C once (or `touch .night/STOP`) = finish the running session, then hand off;
 * Ctrl+C twice = interrupt the session now (the last pushed checkpoint stands).
 *
 * The decisions are pure functions below (unit-tested); `main` only does processes, files and time.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { isDirectRun } from "../src/lib/is-direct-run";

const MIN = 60_000;

export type Options = {
  until: string; // HH:MM local, the soft stop
  graceMin: number; // the hard stop is soft + grace
  maxSessions: number;
  dryRun: boolean; // fake claude (NIGHT_CLAUDE_BIN), sleeps cut to seconds, no preflight beyond the lock
};

export function parseArgs(argv: readonly string[]): Options {
  const o: Options = { until: "07:30", graceMin: 20, maxSessions: 40, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--until") o.until = val();
    else if (a === "--grace") o.graceMin = Number(val());
    else if (a === "--max-sessions") o.maxSessions = Number(val());
    else if (a === "--dry-run") o.dryRun = true;
    else
      throw new Error(
        `unknown option ${a} (use --until HH:MM, --grace N, --max-sessions N, --dry-run)`,
      );
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(o.until)) throw new Error("--until must be HH:MM (24 h)");
  if (!Number.isInteger(o.graceMin) || o.graceMin < 0 || o.graceMin > 60)
    throw new Error("--grace must be 0–60 minutes");
  if (!Number.isInteger(o.maxSessions) || o.maxSessions < 1 || o.maxSessions > 200)
    throw new Error("--max-sessions must be 1–200");
  return o;
}

/** The next local `until` strictly after `now` (so a run started at 08:00 stops at 07:30 tomorrow). */
export function stopTimes(
  now: Date,
  until: string,
  graceMin: number,
): { soft: number; hard: number } {
  const [h = 0, m = 0] = until.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return { soft: d.getTime(), hard: d.getTime() + graceMin * MIN };
}

/** What a session's stream-json output said about how it ended. */
export type Outcome = {
  sessionId: string | null;
  limited: boolean; // refused by a usage limit (5-hour, weekly, …)
  resetsAt: number | null; // epoch ms, when known
  gotResult: boolean; // the session finished its turn (vs killed/crashed)
  isError: boolean;
  resultText: string;
};

export const emptyOutcome = (): Outcome => ({
  sessionId: null,
  limited: false,
  resetsAt: null,
  gotResult: false,
  isError: false,
  resultText: "",
});

const LIMIT_TEXT = /usage limit|limit reached|hit your limit|rate.?limit/i;
const AUTH_TEXT = /please run \/login|invalid api key|not logged in|authentication/i;

/** Seconds or milliseconds since the epoch → ms. */
const epochMs = (n: number) => (n < 1e12 ? n * 1000 : n);

/** A reset time inside a limit message: `…|1764900000` or `resets 3am` / `resets 07:30` (next occurrence). */
export function resetFromText(text: string, now: Date): number | null {
  const epoch = /\|(\d{10,13})\b/.exec(text);
  if (epoch) return epochMs(Number(epoch[1]));
  const t = /resets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (!t) return null;
  let h = Number(t[1]);
  const m = Number(t[2] ?? 0);
  const ap = t[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || m > 59) return null;
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Folds one stream-json line into the outcome. Tool output is never read (it may quote limit wording). */
export function readStreamLine(o: Outcome, line: string, now: Date): Outcome {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return o; // stderr-like noise
  }
  if (typeof msg.session_id === "string" && !o.sessionId) o = { ...o, sessionId: msg.session_id };
  if (msg.type === "rate_limit_event") {
    const info = (msg.rate_limit_info ?? {}) as { status?: string; resetsAt?: number };
    if (info.status === "rejected")
      o = {
        ...o,
        limited: true,
        resetsAt: typeof info.resetsAt === "number" ? epochMs(info.resetsAt) : o.resetsAt,
      };
  }
  if (msg.type === "result") {
    const text = typeof msg.result === "string" ? msg.result : "";
    const isError = msg.is_error === true;
    o = { ...o, gotResult: true, isError, resultText: text };
    if (isError && LIMIT_TEXT.test(text) && !AUTH_TEXT.test(text))
      o = { ...o, limited: true, resetsAt: o.resetsAt ?? resetFromText(text, now) };
  }
  return o;
}

export type Status = "CONTINUE" | "WAIT_CI" | "DONE" | "HANDOFF_DONE";

export function parseStatus(text: string | null): Status | null {
  const w = text?.trim().split(/\s+/)[0]?.toUpperCase();
  return w === "CONTINUE" || w === "WAIT_CI" || w === "DONE" || w === "HANDOFF_DONE" ? w : null;
}

export type LoopState = { sessions: number; noProgress: number; waitCi: number };

export type Next =
  | { kind: "work"; afterMs: number; resumeId: string | null; why: string }
  | { kind: "handoff"; afterMs: number; why: string }
  | { kind: "stop"; why: string };

export const LIMITS = {
  noProgress: 3, // sessions in a row without a pushed commit
  waitCi: 8, // WAIT_CI sessions in a row without one (8 × 10 min)
  limitPadMs: 2 * MIN,
  limitPollMs: 15 * MIN,
  waitCiMs: 10 * MIN,
  crashRetryMs: 2 * MIN,
};

/** What to do after a work session ended. */
export function decide(i: {
  now: number;
  soft: number;
  hard: number;
  state: LoopState;
  maxSessions: number;
  outcome: Outcome;
  status: Status | null;
  progressed: boolean; // a branch on origin moved during the session
  stopRequested: boolean;
}): { next: Next; state: LoopState } {
  const { now, soft, hard, outcome, status, progressed } = i;
  let state = { ...i.state, sessions: i.state.sessions + 1 };
  if (progressed) state = { ...state, noProgress: 0, waitCi: 0 };

  if (i.stopRequested)
    return { state, next: { kind: "handoff", afterMs: 0, why: "stopped by the human" } };
  if (outcome.gotResult && outcome.isError && AUTH_TEXT.test(outcome.resultText))
    return { state, next: { kind: "stop", why: "the Claude CLI is not logged in (H-58)" } };

  if (outcome.limited) {
    const wake =
      outcome.resetsAt !== null ? outcome.resetsAt + LIMITS.limitPadMs : now + LIMITS.limitPollMs;
    const when = new Date(wake).toTimeString().slice(0, 5);
    if (wake >= hard)
      return {
        state,
        next: {
          kind: "stop",
          why: `usage limit resets after the stop time (${when}); last checkpoint stands`,
        },
      };
    if (wake >= soft)
      return {
        state,
        next: { kind: "handoff", afterMs: wake - now, why: `usage limit; handoff at ${when}` },
      };
    // A limit wait is not a failed session: no progress count.
    return {
      state: { ...state, noProgress: i.state.noProgress, waitCi: i.state.waitCi },
      next: {
        kind: "work",
        afterMs: wake - now,
        resumeId: outcome.sessionId,
        why: `usage limit; resume at ${when}${outcome.resetsAt === null ? " (reset unknown, polling)" : ""}`,
      },
    };
  }

  if (now >= soft)
    return { state, next: { kind: "handoff", afterMs: 0, why: "soft stop reached" } };
  if (status === "DONE")
    return {
      state,
      next: { kind: "handoff", afterMs: 0, why: "nothing left that can move without the human" },
    };
  if (state.sessions >= i.maxSessions)
    return {
      state,
      next: { kind: "handoff", afterMs: 0, why: `session cap (${i.maxSessions}) reached` },
    };

  const later = (afterMs: number, resumeId: string | null, why: string): Next =>
    now + afterMs >= soft
      ? { kind: "handoff", afterMs: 0, why: `${why}; soft stop comes first` }
      : { kind: "work", afterMs, resumeId, why };

  if (status === "WAIT_CI") {
    if (!progressed) state = { ...state, waitCi: state.waitCi + 1 };
    if (state.waitCi > LIMITS.waitCi)
      return { state, next: { kind: "handoff", afterMs: 0, why: "waited on CI for over 80 min" } };
    return { state, next: later(LIMITS.waitCiMs, null, "waiting on CI") };
  }

  if (!progressed) state = { ...state, noProgress: state.noProgress + 1 };
  if (state.noProgress >= LIMITS.noProgress)
    return {
      state,
      next: {
        kind: "handoff",
        afterMs: 0,
        why: `${LIMITS.noProgress} sessions in a row pushed nothing`,
      },
    };
  if (status === "CONTINUE") return { state, next: later(0, null, "next session") };
  // No status: killed, crashed, or ended its turn without the night protocol. Resume a cut-off session
  // (its context knows what it was doing); a finished one starts fresh.
  return {
    state,
    next: later(
      LIMITS.crashRetryMs,
      outcome.gotResult ? null : outcome.sessionId,
      "session ended without a status",
    ),
  };
}

/** The Baton line allows a night run: free, or already held by this developer. */
export function batonAllows(progress: string, user: string): boolean {
  const line = /^Baton:.*$/m.exec(progress)?.[0] ?? "";
  return (
    /^Baton:\s*free\b/i.test(line) || line.toLowerCase().includes(`held by ${user.toLowerCase()}`)
  );
}

/** Newest Claude CLI bundled with a VS Code extension (`…/anthropic.claude-code-2.1.334-…`). */
export function newestExtensionBinary(dirs: readonly string[]): string | null {
  const ver = (p: string): [number, number, number] => {
    const v = /anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)/.exec(p);
    return v ? [Number(v[1]), Number(v[2]), Number(v[3])] : [0, 0, 0];
  };
  const sorted = [...dirs].sort((a, b) => {
    const [x, y] = [ver(a), ver(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
  return sorted[0] ?? null;
}

/* ---------------------------------------------------------------- process side ---------------- */

const sh = (cmd: string, args: string[], cwd: string) =>
  spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function resolveClaude(): string | null {
  if (process.env.NIGHT_CLAUDE_BIN) return process.env.NIGHT_CLAUDE_BIN;
  const onPath = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();
  if (onPath) return onPath;
  const roots = [".vscode/extensions", ".vscode-server/extensions", ".cursor/extensions"].map((r) =>
    path.join(os.homedir(), r),
  );
  const found: string[] = [];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs.readdirSync(r)) {
      const bin = path.join(r, d, "resources/native-binary/claude");
      if (d.startsWith("anthropic.claude-code-") && fs.existsSync(bin)) found.push(bin);
    }
  }
  return newestExtensionBinary(found);
}

function trusted(repo: string): boolean {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8")) as {
      projects?: Record<string, { hasTrustDialogAccepted?: boolean }>;
    };
    return cfg.projects?.[repo]?.hasTrustDialogAccepted === true;
  } catch {
    return false;
  }
}

function preflight(repo: string): string[] {
  const problems: string[] = [];
  if (!resolveClaude()) problems.push("Claude CLI not found (install it; H-58)");
  if (!trusted(repo))
    problems.push(
      `this folder isn't trusted by Claude Code: run \`claude\` once in ${repo} and accept (H-58)`,
    );
  if (sh("git", ["status", "--porcelain"], repo).stdout.trim())
    problems.push("uncommitted changes in the tree");
  if (sh("git", ["fetch", "origin", "--prune", "--quiet"], repo).status !== 0)
    problems.push("git fetch failed");
  const lr = sh("git", ["rev-list", "--left-right", "--count", "HEAD...@{u}"], repo);
  if (lr.status !== 0) problems.push("the current branch has no upstream on origin");
  else if (lr.stdout.trim() !== "0\t0")
    problems.push(`branch differs from its upstream (ahead/behind ${lr.stdout.trim()})`);
  const user = sh("git", ["config", "user.name"], repo).stdout.trim();
  const progress = sh("git", ["show", "origin/main:progress/PROGRESS.md"], repo).stdout;
  if (!batonAllows(progress, user)) problems.push("the other developer holds the baton");
  const leftovers = sh(
    "pgrep",
    ["-fl", "next-server|next start|next dev|playwright"],
    repo,
  ).stdout.trim();
  if (leftovers)
    problems.push(
      `leftover processes (stop them first, CLAUDE.md "Leave the laptop light"):\n${leftovers}`,
    );
  return problems;
}

/** Heads on origin: a change means the session pushed something. */
const fingerprint = (repo: string) => sh("git", ["ls-remote", "--heads", "origin"], repo).stdout;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repo = sh("git", ["rev-parse", "--show-toplevel"], process.cwd()).stdout.trim();
  const dir = path.join(repo, ".night");
  fs.mkdirSync(dir, { recursive: true });
  const driverLog = path.join(dir, "driver.log");
  const log = (s: string) => {
    const line = `${new Date().toTimeString().slice(0, 8)} ${s}`;
    process.stdout.write(line + "\n");
    fs.appendFileSync(driverLog, line + "\n");
  };
  const scale = (ms: number) => (opts.dryRun ? Math.min(ms, 3000) : ms);

  const lock = path.join(dir, "lock");
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      /* stale lock */
    }
    if (alive) {
      console.error(`[night] another night run is going (pid ${pid}).`);
      process.exit(1);
    }
  }

  if (!opts.dryRun) {
    const problems = preflight(repo);
    if (problems.length) {
      console.error(`[night] not starting:\n- ${problems.join("\n- ")}`);
      process.exit(1);
    }
    spawnSync("pnpm", ["services:up"], { cwd: repo, stdio: "ignore" });
  }
  fs.writeFileSync(lock, String(process.pid));
  for (const f of ["STOP", "status", "fake-count"]) fs.rmSync(path.join(dir, f), { force: true });

  const claude = opts.dryRun
    ? (process.env.NIGHT_CLAUDE_BIN ?? path.join(repo, "scripts/night-fake-claude.mjs"))
    : (resolveClaude() as string);
  const { soft, hard } = stopTimes(new Date(), opts.until, opts.graceMin);
  log(
    `night run: soft stop ${new Date(soft).toString().slice(0, 21)}, hard ${new Date(hard).toTimeString().slice(0, 5)}, cli ${claude}${opts.dryRun ? " (dry run)" : ""}`,
  );

  if (process.platform === "darwin" && !opts.dryRun)
    spawn("caffeinate", ["-dimsu", "-w", String(process.pid)], { stdio: "ignore" }).unref();

  let child: ChildProcess | null = null;
  const flags = { stop: false };
  let interrupts = 0;
  const interrupt = () => {
    interrupts++;
    if (interrupts === 1) {
      flags.stop = true;
      log(
        "stop requested: the running session finishes, then the handoff (Ctrl+C again = stop now)",
      );
    } else {
      log("stopping now");
      if (child?.pid) process.kill(-child.pid, "SIGINT");
      fs.rmSync(lock, { force: true });
      process.exit(130);
    }
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", () => {
    interrupts = 1;
    interrupt();
  });

  const sleep = async (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (flags.stop || fs.existsSync(path.join(dir, "STOP"))) {
        flags.stop = true;
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(5000, end - Date.now())));
    }
  };

  let n = 0;
  const runSession = (prompt: string, resumeId: string | null, killAt: number): Promise<Outcome> =>
    new Promise((resolve) => {
      n++;
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${n}.jsonl`);
      const out = fs.createWriteStream(file);
      const args = [
        "-p",
        prompt,
        "--permission-mode",
        "auto",
        "--permission-prompts",
        "none",
        "--settings",
        path.join(repo, ".claude/night-settings.json"),
        "--output-format",
        "stream-json",
        "--verbose",
        ...(resumeId ? ["--resume", resumeId] : []),
      ];
      log(
        `session ${n}: ${resumeId ? `resume ${resumeId.slice(0, 8)}` : prompt} → ${path.basename(file)}`,
      );
      const c = spawn(claude, args, {
        cwd: repo,
        detached: true, // own process group: a terminal Ctrl+C reaches the driver only
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          NIGHT_MODE: "1",
          NIGHT_SOFT_STOP: String(Math.floor(soft / 1000)),
          NIGHT_HARD_STOP: String(Math.floor(hard / 1000)),
          CLAUDE_SOUNDS: "off",
        },
      });
      child = c;
      let o = emptyOutcome();
      readline.createInterface({ input: c.stdout }).on("line", (l) => {
        out.write(l + "\n");
        o = readStreamLine(o, l, new Date());
      });
      c.stderr.on("data", (d: Buffer) => out.write(`[stderr] ${d.toString()}`));
      const watchdog = setInterval(() => {
        if (Date.now() < killAt || !child?.pid) return;
        log(
          `session ${n} still running at ${new Date(killAt).toTimeString().slice(0, 5)}: interrupting`,
        );
        try {
          process.kill(-child.pid, "SIGINT");
          setTimeout(() => child?.pid && process.kill(-child.pid, "SIGTERM"), MIN).unref();
        } catch {
          /* already gone */
        }
        clearInterval(watchdog);
      }, 15_000);
      child.on("exit", (code) => {
        clearInterval(watchdog);
        child = null;
        out.end();
        log(
          `session ${n} ended (exit ${code}${o.limited ? ", usage limit" : ""}${o.gotResult ? "" : ", no result"})`,
        );
        resolve(o);
      });
    });

  const readStatus = () => {
    try {
      return parseStatus(fs.readFileSync(path.join(dir, "status"), "utf8"));
    } catch {
      return null;
    }
  };

  void (async () => {
    let state: LoopState = { sessions: 0, noProgress: 0, waitCi: 0 };
    let resumeId: string | null = null;
    let next: Next;
    for (;;) {
      fs.rmSync(path.join(dir, "status"), { force: true });
      const before = fingerprint(repo);
      const outcome = await runSession(
        resumeId
          ? "The usage limit has reset (or this session was cut off). Carry on with the night run exactly where you stopped, following .claude/commands/night.md."
          : "/night",
        resumeId,
        hard + 10 * MIN,
      );
      const status = readStatus();
      ({ next, state } = decide({
        now: Date.now(),
        soft,
        hard,
        state,
        maxSessions: opts.maxSessions,
        outcome,
        status,
        progressed: fingerprint(repo) !== before,
        stopRequested: flags.stop || fs.existsSync(path.join(dir, "STOP")),
      }));
      log(`status ${status ?? "none"} → ${next.kind}: ${next.why}`);
      if (next.kind !== "work") break;
      await sleep(scale(next.afterMs));
      resumeId = flags.stop ? null : next.resumeId;
      if (flags.stop) {
        next = { kind: "handoff", afterMs: 0, why: "stopped by the human" };
        break;
      }
    }
    if (next.kind === "handoff") {
      await sleep(scale(next.afterMs));
      fs.rmSync(path.join(dir, "status"), { force: true });
      const o = await runSession(`/night handoff ${next.why}`, null, Date.now() + 45 * MIN);
      const s = readStatus();
      log(
        s === "HANDOFF_DONE"
          ? "handoff done: the night report is in progress/NIGHT_REPORT.md"
          : `handoff did not finish (${o.limited ? "usage limit" : "no status"}): run /resume in the morning`,
      );
    } else log(`night ended without a handoff: ${next.why}. Run /resume in the morning.`);
    fs.rmSync(lock, { force: true });
    process.exit(0);
  })();
}

if (isDirectRun(import.meta.url)) main();
