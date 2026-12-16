/**
 * P5-08 criterion 4 (bundle analysis per route): joins the Lighthouse spec's measured initial chunks
 * (`.artifacts/lighthouse/<route>-chunks.json`, the scripts each route's HTML loads, gzip) with the Turbopack
 * analyzer's module graph (`next analyze export`, JSON Lines, schema 1) and lists, per route, every module (and its
 * package) over the threshold in the route's initial JS, each with the reason it is there or flagged.
 * Pure: `scripts/bundle-report.ts` runs the build, the export and the file IO.
 */

/** The records of `next analyze export` this report reads (node_modules/next/dist/build/analyze/graph-dump.js). */
type OutputRecord = { type: "output"; route: string; filename: string; modules: string[] };
type GroupRecord = { type: "group"; route: string; kind: string; outputs: string[] };
type PartRecord = {
  type: "part";
  route: string;
  filename: string;
  source_path: string;
  size: number;
  compressed_size: number;
};

export type AnalyzeRoute = {
  /** Output file name → the analyzer's compressed bytes per source path in it. */
  outputs: Map<string, Map<string, number>>;
  /** Outputs of the route's lazy (`async`) chunk groups: never initial JS. */
  asyncOutputs: Set<string>;
};
export type AnalyzeGraph = Map<string, AnalyzeRoute>;

/** The Lighthouse spec's `<route>-chunks.json`. */
export type MeasuredRoute = {
  route: string;
  url: string;
  jsGzipBytes: number;
  chunks: { url: string; gzipBytes: number }[];
};

export type ModuleRow = {
  sourcePath: string;
  pkg: string;
  gzipBytes: number;
  reason: string | null;
};
export type RouteReport = {
  route: string;
  url: string;
  analyzeRoute: string | null;
  jsGzipBytes: number;
  /** Measured chunks the analyzer also built (by file name). */
  matchedChunks: number;
  chunks: number;
  /**
   * Where the module list comes from: the measured chunks by name, or (no name matched: the Lighthouse build and the
   * analyzer build name chunks differently, seen 16 Dec) the analyzer's own initial client JS for the route.
   */
  attribution: "measured" | "analyzer" | "none";
  /** Analyzer client JS files counted when `attribution` is "analyzer". */
  analyzerChunks: number;
  /** Every package's share of the route's initial JS (analyzer's compressed size), largest first. */
  packages: { pkg: string; gzipBytes: number }[];
  /** Modules over the threshold, largest first. */
  big: ModuleRow[];
};

/** Parses `next analyze export` output; other record types (meta, module, route) are skipped. */
export function parseAnalyzeExport(jsonl: string): AnalyzeGraph {
  const graph: AnalyzeGraph = new Map();
  const routeOf = (name: string): AnalyzeRoute => {
    let r = graph.get(name);
    if (!r) {
      r = { outputs: new Map(), asyncOutputs: new Set() };
      graph.set(name, r);
    }
    return r;
  };
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    const rec = JSON.parse(line) as { type?: string; schema_version?: number };
    if (rec.type === "meta" && rec.schema_version !== 1)
      throw new Error(`next analyze export schema ${String(rec.schema_version)}, expected 1`);
    if (rec.type === "output") {
      const o = rec as OutputRecord;
      const out = routeOf(o.route).outputs;
      if (!out.has(o.filename)) out.set(o.filename, new Map());
    } else if (rec.type === "group") {
      const g = rec as GroupRecord;
      if (g.kind === "async") for (const o of g.outputs) routeOf(g.route).asyncOutputs.add(o);
    } else if (rec.type === "part") {
      const p = rec as PartRecord;
      const out = routeOf(p.route).outputs;
      const parts = out.get(p.filename) ?? new Map<string, number>();
      parts.set(p.source_path, (parts.get(p.source_path) ?? 0) + p.compressed_size);
      out.set(p.filename, parts);
    }
  }
  return graph;
}

/** An analyzer route (`/(customer)/(pages)/vault/[id]`, optional `/page` suffix) as a matcher for URL paths. */
export function routeMatcher(analyzeRoute: string): {
  matches: (pathname: string) => boolean;
  dynamic: number;
} {
  const segments = analyzeRoute
    .replace(/\/page$/, "")
    .split("/")
    .filter((s) => s !== "" && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  const catchAll = segments.length > 0 && /^\[\[?\.\.\..+\]\]?$/.test(segments.at(-1) ?? "");
  const fixed = catchAll ? segments.slice(0, -1) : segments;
  const params = fixed.filter((s) => /^\[.+\]$/.test(s)).length;
  // Segment by segment (no RegExp built from a route name): a param matches any one segment, a trailing catch-all
  // any rest.
  const matches = (pathname: string): boolean => {
    const parts = pathname.split("/").filter((s) => s !== "");
    if (catchAll ? parts.length < fixed.length : parts.length !== fixed.length) return false;
    return fixed.every((s, i) => /^\[.+\]$/.test(s) || s === parts[i]);
  };
  return { matches, dynamic: params + (catchAll ? 2 : 0) };
}

/** The analyzer route serving a URL path (query dropped); the most specific match wins. */
export function matchAnalyzeRoute(url: string, routes: Iterable<string>): string | null {
  const pathname = new URL(url, "http://x").pathname.replace(/(.)\/$/, "$1");
  let best: { route: string; dynamic: number } | null = null;
  for (const route of routes) {
    const { matches, dynamic } = routeMatcher(route);
    if (matches(pathname) && (best === null || dynamic < best.dynamic)) best = { route, dynamic };
  }
  return best?.route ?? null;
}

/** The npm package a source path belongs to (the last `node_modules/` segment), else `app: <top two dirs>`. */
export function packageOf(sourcePath: string): string {
  const clean = sourcePath.replace(/^\[project\]\//, "");
  const nm = clean.lastIndexOf("node_modules/");
  if (nm >= 0) {
    const [first = "", second = ""] = clean.slice(nm + "node_modules/".length).split("/");
    return first.startsWith("@") ? `${first}/${second}` : first;
  }
  return `app: ${clean.split("/").slice(0, 3).join("/")}`;
}

const basename = (u: string): string => new URL(u, "http://x").pathname.split("/").pop() ?? u;

/** A browser script the route loads up front: client JS (`static/chunks/*.js`) outside any lazy group. */
const isInitialClientJs = (file: string, route: AnalyzeRoute): boolean =>
  file.includes("static/chunks/") && file.endsWith(".js") && !route.asyncOutputs.has(file);

/**
 * One route's report: the analyzer's outputs that are the route's measured initial chunks (same file name), summed
 * per module and per package. When no name matches (the analyzer's build names chunks differently from the
 * Lighthouse build's, 16 Dec), the analyzer's own initial client JS for the route is used instead.
 * `reasons`: first matching pattern (tested against the source path and the package) names why a big module stays.
 */
export function routeReport(
  measured: MeasuredRoute,
  graph: AnalyzeGraph,
  reasons: readonly (readonly [RegExp, string])[],
  thresholdBytes = 20 * 1024,
): RouteReport {
  const analyzeRoute = matchAnalyzeRoute(measured.url, graph.keys());
  const route = analyzeRoute ? graph.get(analyzeRoute) : undefined;
  const byName = new Map<string, Map<string, number>>();
  for (const [file, parts] of route?.outputs ?? []) byName.set(basename(file), parts);
  const modules = new Map<string, number>();
  const add = (parts: Map<string, number>): void => {
    for (const [src, bytes] of parts) modules.set(src, (modules.get(src) ?? 0) + bytes);
  };
  let matchedChunks = 0;
  for (const c of measured.chunks) {
    const parts = byName.get(basename(c.url));
    if (!parts) continue;
    matchedChunks += 1;
    add(parts);
  }
  let analyzerChunks = 0;
  if (matchedChunks === 0 && route)
    for (const [file, parts] of route.outputs)
      if (isInitialClientJs(file, route)) {
        analyzerChunks += 1;
        add(parts);
      }
  const attribution = matchedChunks > 0 ? "measured" : analyzerChunks > 0 ? "analyzer" : "none";
  const packages = new Map<string, number>();
  for (const [src, bytes] of modules) {
    const pkg = packageOf(src);
    packages.set(pkg, (packages.get(pkg) ?? 0) + bytes);
  }
  const big = [...modules]
    .filter(([, bytes]) => bytes > thresholdBytes)
    .map(([sourcePath, gzipBytes]) => {
      const pkg = packageOf(sourcePath);
      const reason = reasons.find(([re]) => re.test(sourcePath) || re.test(pkg))?.[1] ?? null;
      return { sourcePath, pkg, gzipBytes, reason };
    })
    .sort((a, b) => b.gzipBytes - a.gzipBytes);
  return {
    route: measured.route,
    url: measured.url,
    analyzeRoute,
    jsGzipBytes: measured.jsGzipBytes,
    matchedChunks,
    chunks: measured.chunks.length,
    attribution,
    analyzerChunks,
    packages: [...packages]
      .map(([pkg, gzipBytes]) => ({ pkg, gzipBytes }))
      .sort((a, b) => b.gzipBytes - a.gzipBytes),
    big,
  };
}

const kb = (b: number): string => `${(b / 1024).toFixed(1)} KB`;

/** The markdown report: per route, measured total, the top packages and every module over the threshold. */
export function renderReport(reports: readonly RouteReport[], thresholdBytes = 20 * 1024): string {
  const lines = [
    "# Bundle report (P5-08 criterion 4)",
    "",
    `Initial JS per route (measured gzip, the Lighthouse spec) joined with \`next analyze export\` (the analyzer's compressed size per module, each part compressed alone, so a route's module sizes add up to more than its measured gzip: read them as shares). Modules over ${kb(thresholdBytes)} gzip in a route's initial JS are listed with their reason; UNJUSTIFIED means remove or explain.`,
    "",
    "| Route | Initial JS (gzip) | Modules from | Modules > threshold |",
    "|---|---|---|---|",
    ...reports.map(
      (r) =>
        `| ${r.route} (\`${r.url}\`) | ${kb(r.jsGzipBytes)} | ${r.attribution === "analyzer" ? `analyzer, ${String(r.analyzerChunks)} files` : `${String(r.matchedChunks)}/${String(r.chunks)}`} | ${String(r.big.length)} |`,
    ),
  ];
  for (const r of reports) {
    lines.push(
      "",
      `## ${r.route}`,
      "",
      `Analyzer route: \`${r.analyzeRoute ?? "none"}\`. Top packages: ${r.packages
        .slice(0, 8)
        .map((p) => `${p.pkg} ${kb(p.gzipBytes)}`)
        .join(", ")}.`,
      "",
    );
    if (r.big.length === 0) lines.push("No module over the threshold.");
    for (const m of r.big)
      lines.push(`- ${kb(m.gzipBytes)} \`${m.sourcePath}\`: ${m.reason ?? "**UNJUSTIFIED**"}`);
  }
  return `${lines.join("\n")}\n`;
}
