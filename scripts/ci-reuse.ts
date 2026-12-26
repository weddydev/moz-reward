/**
 * CI on main: was this exact code already tested? (process change, human talha.syed, 27 Dec 2026)
 *
 * Every change passes the full CI on its `wip/` branch before it may reach main (scripts/pre-push.ts), and the merge
 * commit usually holds the same code: 49 of 49 main runs from 21 to 25 Dec repeated a green run. When a green
 * **push** run exists for this commit, or for an ancestor it differs from only in docs/progress files, ci.yml skips
 * the test jobs on main; the secrets scan and the production image with its Trivy scan always run.
 *
 * Prints `tested=true|false` for $GITHUB_OUTPUT. Every doubt is `false`: the full run happens.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { changedFiles, ciVerdict, needsGate, type CiRun, type CiVerdict } from "./pre-push";
import { isDirectRun } from "../src/lib/is-direct-run";

export type ReuseRun = CiRun & { event: string };

/**
 * Only runs of a push count: this repo is public, and a pull request's run (a fork may change the workflow itself)
 * proves nothing. The run asking the question is left out, or it would wait for itself.
 */
export function reuseVerdict(
  sha: string,
  runs: readonly ReuseRun[],
  currentRunId: number,
  deps: Parameters<typeof ciVerdict>[2],
): CiVerdict {
  return ciVerdict(
    sha,
    runs.filter((r) => r.event === "push" && r.databaseId !== currentRunId),
    deps,
  );
}

const git = (args: string[]) => spawnSync("git", args, { encoding: "utf8" });

function listRuns(): ReuseRun[] | null {
  const r = spawnSync(
    "gh",
    [
      "run",
      "list",
      "--workflow",
      "ci.yml",
      "--limit",
      "100",
      "--json",
      "headSha,status,conclusion,databaseId,event",
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout) as ReuseRun[];
  } catch {
    return null;
  }
}

function main(): void {
  const sha = process.env.GITHUB_SHA ?? "";
  const runId = Number(process.env.GITHUB_RUN_ID);
  const runs =
    /^[0-9a-f]{40}$/.test(sha) && Number.isInteger(runId) && runId > 0 ? listRuns() : null;
  const verdict: CiVerdict = runs
    ? reuseVerdict(sha, runs, runId, {
        isAncestor: (a, b) => git(["merge-base", "--is-ancestor", a, b]).status === 0,
        // The pre-push hook's own list: a range git can't read counts as changed code.
        docsOnly: (a, b) =>
          !needsGate(changedFiles({ localRef: "", localSha: b, remoteRef: "", remoteSha: a })),
      })
    : { ok: false, why: "the list of CI runs can't be read" };
  console.warn(
    verdict.ok
      ? `This code passed CI as ${verdict.via}: the test jobs are not repeated.`
      : `Full run: ${verdict.why}.`,
  );
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `tested=${String(verdict.ok)}\n`);
}

if (isDirectRun(import.meta.url)) main();
