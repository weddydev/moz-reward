/**
 * P5-08 criterion 4: bundle analysis per route, saved to `.artifacts/bundle/`.
 *
 *   tsx scripts/bundle-report.ts            # next analyze --output (E2E env, into .next), export, report
 *   tsx scripts/bundle-report.ts --no-build # report from the last snapshot
 *
 * Reads `.artifacts/lighthouse/<route>-chunks.json` (written by `pnpm test:lighthouse`: each route's initial chunks,
 * gzip) and the analyzer's module graph (`next analyze export`), writes `report.md` / `report.json`, and copies the
 * analyzer's own UI data to `.artifacts/bundle/analyze/`. Exits 1 when a module over 20 KB gzip in a route's
 * initial JS has no reason below (remove it, or say why it stays).
 */
import "./load-env";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { NEXT_CLI } from "./e2e";
import {
  parseAnalyzeExport,
  renderReport,
  routeReport,
  type MeasuredRoute,
} from "./lib/bundle-report";
import { e2eVapid } from "./lib/e2e-vapid";
import { isDirectRun } from "../src/lib/is-direct-run";
import { e2eServerEnv } from "../tests/e2e/support/server-env";

const LIGHTHOUSE = path.join(".artifacts", "lighthouse");
const OUT = path.join(".artifacts", "bundle");
const SNAPSHOT = "p5-08";
/** The analyzer builds into Next's default dir (excluded from tsc, unused by `next dev`, which writes `.next/dev`). */
const DIST = ".next";

/**
 * Why each big module stays (tested against the source path and its package; first match wins). A module over the
 * threshold with no entry here is UNJUSTIFIED.
 */
export const REASONS: readonly (readonly [RegExp, string])[] = [
  [
    /react-dom-client\.production\.js$/,
    "framework runtime (React DOM, shipped by Next); every route needs it",
  ],
  [
    /polyfill-nomodule\.js$/,
    "Next's legacy polyfills, loaded with `<script nomodule>`: browsers with ES modules (every supported one) never download it, so it is not in the measured initial JS",
  ],
  [
    /\/jsqr\//,
    "the QR decoder for the camera, on the two scan pages only (`/scan`, `/dashboard/scan`): the page's purpose, needed as soon as the camera starts",
  ],
];

function analyze(): void {
  const env = e2eServerEnv();
  const vapid = e2eVapid({ ...process.env, ...env });
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...vapid.add,
    ...env,
    NEXT_DIST_DIR: DIST,
    NEXT_TELEMETRY_DISABLED: "1",
  };
  Reflect.deleteProperty(buildEnv, "NODE_ENV");
  const r = spawnSync(process.execPath, [NEXT_CLI, "analyze", "--output", "--snapshot", SNAPSHOT], {
    env: buildEnv,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (r.status !== 0) throw new Error(`next analyze failed (${String(r.status)})`);
}

function exportGraph(file: string): void {
  const fd = openSync(file, "w");
  try {
    const r = spawnSync(
      process.execPath,
      [NEXT_CLI, "analyze", "export", "--snapshot", SNAPSHOT, "--dist-dir", DIST],
      { stdio: ["ignore", fd, "inherit"] },
    );
    if (r.status !== 0) throw new Error(`next analyze export failed (${String(r.status)})`);
  } finally {
    closeSync(fd);
  }
}

function main(): void {
  mkdirSync(OUT, { recursive: true });
  if (!process.argv.includes("--no-build")) analyze();
  const graphFile = path.join(OUT, "graph.jsonl");
  exportGraph(graphFile);
  cpSync(path.join(DIST, "diagnostics", "analyze"), path.join(OUT, "analyze"), { recursive: true });
  const graph = parseAnalyzeExport(readFileSync(graphFile, "utf8"));
  const measured = readdirSync(LIGHTHOUSE)
    .filter((f) => f.endsWith("-chunks.json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(LIGHTHOUSE, f), "utf8")) as MeasuredRoute);
  if (measured.length === 0)
    throw new Error(`no ${LIGHTHOUSE}/*-chunks.json: run pnpm test:lighthouse first`);
  const reports = measured.map((m) => routeReport(m, graph, REASONS));
  writeFileSync(path.join(OUT, "report.md"), renderReport(reports));
  writeFileSync(path.join(OUT, "report.json"), JSON.stringify(reports, null, 2));
  const unmatched = reports.filter((r) => r.matchedChunks < r.chunks);
  const unjustified = reports.flatMap((r) =>
    r.big.filter((m) => m.reason === null).map((m) => `${r.route}: ${m.sourcePath}`),
  );
  console.warn(
    `[bundle] ${String(reports.length)} routes → ${OUT}/report.md · chunks not in the analyzer: ${String(unmatched.length)} route(s) · unjustified modules: ${String(unjustified.length)}`,
  );
  for (const u of [...new Set(unjustified)]) console.warn(`[bundle] UNJUSTIFIED ${u}`);
  if (unjustified.length > 0) process.exitCode = 1;
}

if (isDirectRun(import.meta.url)) main();
