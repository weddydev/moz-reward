// Claude Code PostToolUse hook: warns when a session has grown too long (process change, human talha.syed, 27 Dec
// 2026). From 21 to 25 Dec about 86% of the token cost was the conversation being written and read again, and
// sessions reached 388k tokens although CLAUDE.md §4 says to stop at about 150k. A rule nobody measures isn't kept,
// so this one is measured: past 150k, and again every 25k, Claude is told to finish the step and checkpoint.
// It reads the size of the last request from the session's own log. It never blocks, and any error is silent.
// Plain JavaScript with no dependencies: it runs after every tool call.
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LIMIT = 150_000;
export const STEP = 25_000;
const TAIL_BYTES = 512 * 1024;

/** Tokens of the newest request in a piece of a session log (JSON lines), or 0. The first line may be cut off. */
export function contextTokens(log) {
  const lines = log.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"usage"')) continue;
    try {
      const entry = JSON.parse(lines[i]);
      const u = entry.type === "assistant" ? entry.message?.usage : null;
      if (!u) continue;
      const n =
        (u.input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0);
      if (n > 0) return n;
    } catch {
      // a cut-off or foreign line
    }
  }
  return 0;
}

/** 0 below the limit, then 1, 2, 3 … for every further STEP. */
export function band(tokens) {
  return tokens < LIMIT ? 0 : 1 + Math.floor((tokens - LIMIT) / STEP);
}

/** The log to measure: a helper's own one when the call came from a helper. */
export function logPath(input) {
  const main = typeof input.transcript_path === "string" ? input.transcript_path : "";
  if (!main || !input.agent_id) return main;
  if (!/^[\w-]+$/.test(String(input.agent_id))) return "";
  return path.join(main.replace(/\.jsonl$/, ""), "subagents", `agent-${input.agent_id}.jsonl`);
}

export function message(tokens, helper) {
  const k = Math.round(tokens / 1000);
  return helper
    ? `This helper's conversation is ${k}k tokens (limit 150k). Finish the current step, commit it, and return a short report with what is left; the main session starts a fresh helper for the rest.`
    : `This session is ${k}k tokens (limit 150k, CLAUDE.md §4). Finish the current step, then /checkpoint and tell the human to run /clear and /resume. Start nothing new here.`;
}

function tail(file) {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function main() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const file = logPath(input);
  if (!file || !existsSync(file)) return;
  const tokens = contextTokens(tail(file));
  const now = band(tokens);
  const key = path.basename(file, ".jsonl").replace(/[^\w-]/g, "");
  const marker = path.join(os.tmpdir(), `moz-context-${key}`);
  const before = existsSync(marker) ? Number(readFileSync(marker, "utf8")) || 0 : 0;
  if (now === before) return;
  writeFileSync(marker, String(now)); // also when it shrank (compaction), so the next rise warns again
  if (now < before) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: message(tokens, Boolean(input.agent_id)),
      },
    }),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    main();
  } catch {
    // a warning is never worth an error in the session
  }
}
