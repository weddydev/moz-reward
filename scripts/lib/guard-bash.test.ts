import { describe, expect, it } from "vitest";
import { verdict } from "./guard-bash.mjs";

describe("guard-bash (KI-209)", () => {
  it.each([
    "git push --no-verify origin wip/x",
    "git push --no-verify --dry-run origin --delete wip/dbg-P3-01-1",
    "cd repo; git commit --no-verify -m x",
    "git commit -n -m 'msg'",
    "git commit -qn -m 'msg'",
    "git -c core.hooksPath=/dev/null push origin main",
    "git config core.hooksPath /tmp/none",
    "HUSKY=0 git push origin main",
    "git merge --no-verify wip/x",
  ])("[P3-A] refuses a hook bypass: %s", (cmd) => {
    expect(verdict(cmd)).toMatch(/hook/i);
  });

  it.each([
    "git push origin --delete wip/x",
    "git push --dry-run origin --delete wip/x",
    "git push -d origin wip/x",
    "git push origin :wip/x",
    "git push origin +:refs/heads/wip/x",
    "git push --porcelain origin --delete=wip/x",
  ])("[P3-A] refuses a remote branch delete in any spelling: %s", (cmd) => {
    expect(verdict(cmd)).toMatch(/delet/i);
  });

  it.each([
    "git push origin wip/P3-A-close",
    "git push --force-with-lease origin wip/x",
    "git commit -q -F - <<'EOF'\nfix: the -n flag in a message body -n\nEOF",
    "git log --oneline -n 5",
    "git commit -m 'never use --no-verify' --quiet",
    "grep -rn -- --no-verify progress/",
    "echo git push --no-verify",
    "git branch -d wip/old",
    "pnpm check",
    "git push origin wip/a:wip/a",
  ])("[P3-A] allows ordinary commands: %s", (cmd) => {
    expect(verdict(cmd)).toBeNull();
  });
});
