// Gate step watchdog (21 Nov 2026): `node watchdog.mjs <timeout ms> <cmd> [args…]`.
//
// Runs one gate step and kills its whole process tree if it runs past the timeout, so a hung step fails in
// minutes with a clear message instead of blocking the gate for good (gate 21 Nov: the integration run wrote
// its report, then its process never exited and the gate waited ~55 min). `spawnSync`'s own `timeout` is not
// enough on Windows: pnpm runs through cmd.exe there, and killing the shell leaves the child holding the pipe.
//
// - Output is passed through unchanged; exit code is the step's own.
// - On timeout: a `[gate] TIMED OUT` line on stderr, the tree is killed (taskkill /T on Windows, the process
//   group elsewhere), exit 124.
// - When the step exits but a stray grandchild keeps its output pipe open, the watchdog still exits after 10 s.
// - SIGINT/SIGTERM/SIGHUP to the watchdog: the tree is killed, exit 130/143/129.
// - `GATE_WATCHDOG_SHELL=1`: run through a shell (pnpm.cmd on Windows); the caller has checked the arguments.
// Plain JavaScript so it starts without tsx.
import { spawn, spawnSync } from "node:child_process";

const [, , ms, cmd, ...args] = process.argv;
const timeoutMs = Number(ms);
if (!cmd || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  process.stderr.write("usage: node watchdog.mjs <timeout ms> <cmd> [args…]\n");
  process.exit(2);
}
const win = process.platform === "win32";
// The gate starts pnpm as `node <pnpm.cjs>` (no shell). GATE_WATCHDOG_SHELL is set only for pnpm.cmd on
// Windows when pnpm's entry is unknown, after the caller's assertShellSafe allowed every argument.
// nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true
const child = spawn(cmd, args, {
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.env.GATE_WATCHDOG_SHELL === "1",
  detached: !win, // own process group, so the whole tree can be killed
  env: process.env,
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);

function killTree() {
  if (child.pid === undefined) return;
  if (win) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

let done = false;
let timingOut = false; // set at the timeout: from then on only the grace poll ends the watchdog, with 124
const finish = (code) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  process.exitCode = code;
  // Let piped output drain, then leave even if a grandchild still holds a pipe.
  setTimeout(() => process.exit(code), 200).unref();
};

/** True while any process of the step's group is left (POSIX: signal 0 to the group). */
function groupAlive() {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

// On timeout the group gets SIGINT first and up to GRACE_MS to exit, then SIGKILL. Playwright starts its
// webServer in a process group of its own and stops it only on a signal it can catch, so a bare SIGKILL left
// `next start` on :3100 for the next step (P2-16 gate, 6 Dec; KI-02).
const GRACE_MS = 10_000;
const timer = setTimeout(() => {
  const min = (timeoutMs / 60000).toFixed(1);
  process.stderr.write(
    `\n[gate] TIMED OUT after ${min} min: the step did not finish (a hung process?); killed its process tree\n`,
  );
  timingOut = true;
  if (win || child.pid === undefined) {
    killTree();
    finish(124);
    return;
  }
  try {
    process.kill(-child.pid, "SIGINT");
  } catch {
    /* already gone */
  }
  const until = Date.now() + GRACE_MS;
  const poll = setInterval(() => {
    if (groupAlive() && Date.now() < until) return;
    clearInterval(poll);
    killTree();
    finish(124);
  }, 200);
}, timeoutMs);

// Ctrl+C / kill on the gate: take the step's tree down too (it runs in its own process group, so the signal
// never reached it and `next start` kept :3100 for the next gate; PD-A code review M2). 128 + signal number.
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  process.on(signal, () => {
    process.stderr.write(`\n[gate] ${signal}: killing the step's process tree\n`);
    clearTimeout(timer);
    killTree();
    done = true;
    process.exit(code);
  });
}

child.on("error", (err) => {
  process.stderr.write(`\n[gate] could not start ${cmd}: ${err.message}\n`);
  finish(127);
});
child.on("close", (code, signal) => {
  if (!timingOut) finish(code ?? (signal ? 1 : 0));
});
child.on("exit", (code, signal) => {
  // "close" waits for the pipes; a stray grandchild can hold them open. Give it 10 s, then go.
  setTimeout(() => {
    if (!done && !timingOut) {
      killTree();
      finish(code ?? (signal ? 1 : 0));
    }
  }, 10_000).unref();
});
