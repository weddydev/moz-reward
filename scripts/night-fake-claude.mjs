#!/usr/bin/env node
// Stand-in for the Claude CLI in `pnpm night --dry-run` (docs/plans/night-mode.md §7 step 5).
// Each call plays the next scene and writes what a real night session would: stream-json on stdout and
// `.night/status`. Scenes: 1 CONTINUE · 2 usage limit (reset in 60 s, no status) · 3 must be a
// `--resume` of session 2, CONTINUE · 4 DONE · any `/night handoff …` prompt: HANDOFF_DONE.
import fs from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), ".night");
const counter = path.join(dir, "fake-count");
const n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0) + 1;
const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1] ?? "";
const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const status = (s) => fs.writeFileSync(path.join(dir, "status"), s + "\n");
const id = resume ?? `fake-${n}`;

process.stderr.write(
  `fake claude #${n}: prompt=${JSON.stringify(prompt.slice(0, 40))} resume=${resume}\n`,
);
say({ type: "system", subtype: "init", session_id: id, permissionMode: "auto" });

if (prompt.startsWith("/night handoff")) {
  status("HANDOFF_DONE");
  say({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "handoff written",
    session_id: id,
  });
  process.exit(0);
}
fs.writeFileSync(counter, String(n));
if (n === 2) {
  say({
    type: "rate_limit_event",
    rate_limit_info: {
      status: "rejected",
      resetsAt: Math.floor(Date.now() / 1000) + 60,
      rateLimitType: "five_hour",
    },
  });
  say({
    type: "result",
    subtype: "error",
    is_error: true,
    result: "You've hit your limit",
    session_id: id,
  });
  process.exit(1);
}
if (n === 3 && resume !== "fake-2") {
  process.stderr.write("fake claude: expected --resume fake-2\n");
  process.exit(2);
}
status(n >= 4 ? "DONE" : "CONTINUE");
say({ type: "result", subtype: "success", is_error: false, result: `scene ${n}`, session_id: id });
