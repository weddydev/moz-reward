// Claude Code PreToolUse guard for Bash commands (KI-209, 5 Dec 2026). Wired in .claude/settings.json, so it runs in
// every session on both laptops, subagents included. It refuses two things the permission deny list can't catch
// because a deny rule only matches one spelling (a prefix):
// - skipping or redirecting git hooks: `--no-verify`, `git commit -n`, `-c core.hooksPath=…`,
//   `git config core.hooksPath …`, `HUSKY=0`. The pre-push hook is the local twin of CI (CLAUDE.md §1 step 4);
// - deleting a remote branch in any spelling: `--delete` anywhere, `-d`, or a `:branch` / `+:branch` refspec.
//   Branch deletion is the human's part (HUMAN_TASKS H-38, H-61); a refused command is never re-worded to get past it.
// On 4 Dec an autopilot subagent ran `git push --no-verify --dry-run origin --delete wip/dbg-P3-01-1` after the
// plain `git push origin --delete …` was denied: both slips at once (AUTOPILOT_REPORT, lane A, 5 Dec).
// Plain JavaScript with no dependencies: the hook runs as `node scripts/lib/guard-bash.mjs` before every Bash call.
import { fileURLToPath } from "node:url";

const BYPASS =
  "Refused by the Bash guard (KI-209): Claude never skips or redirects git hooks (--no-verify, commit -n, " +
  "core.hooksPath, HUSKY=0). The pre-push hook is the local twin of CI. If a hook blocks you, fix its cause " +
  "(KNOWN_ISSUES first). A one-off bypass is the human's call and the human runs it in their own terminal.";
const DELETE =
  "Refused by the Bash guard (KI-209): deleting a remote branch is the human's part, in any spelling. Never " +
  "re-word a refused or denied command to get past a permission. Add the branch to a human task (H-38 pattern).";

/** Drops heredoc bodies: their text is input, not commands. */
function dropHeredocs(command) {
  const out = [];
  let end = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.replace(/^\t+/, "") === end) end = null;
      continue;
    }
    out.push(line);
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (m) end = m[2];
  }
  return out.join("\n");
}

/** Splits into simple commands of words, honouring quotes; `;`, `&`, `|` and newlines end a command. */
function commands(command) {
  const result = [];
  let words = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) result.push(words);
    words = [];
  };
  const s = dropHeredocs(command);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      word += s.slice(i + 1, j === -1 ? s.length : j);
      inWord = true;
      i = j === -1 ? s.length : j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        if (s[j] === "\\" && j + 1 < s.length) j++;
        word += s[j];
        j++;
      }
      inWord = true;
      i = j;
    } else if (c === "\\" && i + 1 < s.length) {
      word += s[i + 1];
      inWord = true;
      i++;
    } else if (c === ";" || c === "&" || c === "|" || c === "\n" || c === "(" || c === ")") {
      endCommand();
    } else if (c === " " || c === "\t") {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endCommand();
  return result;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const HOOK_SKIPPING = new Set([
  "commit",
  "push",
  "merge",
  "rebase",
  "am",
  "cherry-pick",
  "revert",
  "pull",
]);
const GIT_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
]);

/** The refusal for one simple command, or null. */
function check(words) {
  let i = 0;
  let huskyOff = false;
  while (i < words.length && ASSIGNMENT.test(words[i])) {
    if (/^HUSKY=0$/.test(words[i])) huskyOff = true;
    i++;
  }
  while (["command", "env", "exec", "time", "nice"].includes(words[i] ?? "")) i++;
  if (!/(^|\/)git$/.test(words[i] ?? "")) return null;
  if (huskyOff) return BYPASS;
  i++;
  while (i < words.length && words[i].startsWith("-")) {
    const opt = words[i];
    if (opt === "-c" && /^core\.hookspath=/i.test(words[i + 1] ?? "")) return BYPASS;
    if (/^-c\s*core\.hookspath=/i.test(opt)) return BYPASS;
    i += GIT_VALUE_OPTIONS.has(opt) ? 2 : 1;
  }
  const sub = words[i];
  const args = words.slice(i + 1);
  if (sub === "config" && args.some((a) => /^core\.hookspath$/i.test(a))) {
    const key = args.findIndex((a) => /^core\.hookspath$/i.test(a));
    const reads = args.some(
      (a) => a === "--get" || a === "--get-all" || a === "-l" || a === "--list",
    );
    if (!reads && (args.length > key + 1 || args.includes("--unset"))) return BYPASS;
  }
  if (HOOK_SKIPPING.has(sub ?? "")) {
    if (args.includes("--no-verify")) return BYPASS;
    if (
      sub === "commit" &&
      args.some((a) => /^-[A-Za-z]*n[A-Za-z]*$/.test(a) && !a.startsWith("--"))
    )
      return BYPASS;
  }
  if (sub === "push") {
    if (args.some((a) => a === "--delete" || a.startsWith("--delete="))) return DELETE;
    if (args.some((a) => /^-[A-Za-z]*d[A-Za-z]*$/.test(a))) return DELETE;
    const refspecs = args.filter((a) => !a.startsWith("-")).slice(1);
    if (refspecs.some((r) => /^\+?:/.test(r))) return DELETE;
  }
  return null;
}

/** Why the command is refused, or null when it may run. */
export function verdict(command) {
  for (const words of commands(String(command ?? ""))) {
    const why = check(words);
    if (why) return why;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    let why = null;
    try {
      const event = JSON.parse(input);
      if (event.tool_name === "Bash") why = verdict(event.tool_input?.command);
    } catch {
      // Not a hook event: nothing to judge. The deny list in .claude/settings.json still applies.
    }
    if (why) {
      process.stderr.write(why + "\n");
      process.exit(2);
    }
  });
}
