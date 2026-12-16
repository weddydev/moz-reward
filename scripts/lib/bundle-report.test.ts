import { describe, expect, it } from "vitest";
import {
  matchAnalyzeRoute,
  packageOf,
  parseAnalyzeExport,
  renderReport,
  routeReport,
  type MeasuredRoute,
} from "./bundle-report";

const KB = 1024;
const REACT_DOM =
  "[project]/node_modules/.pnpm/react-dom@19.2.0/node_modules/react-dom/cjs/react-dom-client.production.js";
const MOTION =
  "[project]/node_modules/.pnpm/motion-dom@12.0.0/node_modules/motion-dom/dist/es/index.mjs";
const WALLET = "[project]/src/features/wallet/WalletList.tsx";

function jsonl(records: object[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n");
}

const EXPORT = jsonl([
  { type: "meta", schema_version: 1, snapshot_name: "p5-08", route_count: 2, selected_routes: 2 },
  {
    type: "module",
    ident: "a",
    path: REACT_DOM,
    dependencies: { sync: [], async: [], traced: [] },
  },
  { type: "route", route: "/(customer)/(pages)/wallet/page", entries: [] },
  {
    type: "output",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/aa11.js",
    modules: [],
  },
  {
    type: "output",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/bb22.js",
    modules: [],
  },
  {
    type: "output",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/lazy.js",
    modules: [],
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/aa11.js",
    source_path: REACT_DOM,
    size: 180 * KB,
    compressed_size: 58 * KB,
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/bb22.js",
    source_path: WALLET,
    size: 30 * KB,
    compressed_size: 9 * KB,
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/bb22.js",
    source_path: MOTION,
    size: 70 * KB,
    compressed_size: 22 * KB,
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/lazy.js",
    source_path: "[project]/src/features/game/StackGame.tsx",
    size: 90 * KB,
    compressed_size: 30 * KB,
  },
  {
    type: "group",
    route: "/(customer)/(pages)/wallet/page",
    id: 0,
    kind: "async",
    outputs: ["static/chunks/lazy.js"],
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "server/chunks/ssr/wallet.js",
    source_path: WALLET,
    size: 40 * KB,
    compressed_size: 12 * KB,
  },
  {
    type: "part",
    route: "/(customer)/(pages)/wallet/page",
    filename: "static/chunks/app.css",
    source_path: "[project]/src/app/globals.css",
    size: 90 * KB,
    compressed_size: 25 * KB,
  },
  { type: "route", route: "/(customer)/(pages)/vault/[id]/page", entries: [] },
  { type: "route", route: "/(shop)/dashboard/[...rest]/page", entries: [] },
  { type: "route", route: "/(shop)/(pages)/dashboard/requests/page", entries: [] },
  { type: "route", route: "/page", entries: [] },
]);

const WALLET_MEASURED: MeasuredRoute = {
  route: "wallet-50",
  url: "/wallet",
  jsGzipBytes: 90 * KB,
  chunks: [
    { url: "http://127.0.0.1:3100/_next/static/chunks/aa11.js", gzipBytes: 59 * KB },
    { url: "http://127.0.0.1:3100/_next/static/chunks/bb22.js", gzipBytes: 31 * KB },
  ],
};

describe("[P5-08] bundle report: analyzer export and route matching", () => {
  it("[P5-08] reads outputs and parts per route, summing compressed bytes per source path", () => {
    const graph = parseAnalyzeExport(EXPORT);
    const wallet = graph.get("/(customer)/(pages)/wallet/page");
    expect(wallet?.outputs.get("static/chunks/bb22.js")?.get(MOTION)).toBe(22 * KB);
    expect([...(wallet?.outputs.keys() ?? [])]).toHaveLength(5);
    expect([...(wallet?.asyncOutputs ?? [])]).toEqual(["static/chunks/lazy.js"]);
  });

  it("[P5-08] refuses an export schema other than 1", () => {
    expect(() => parseAnalyzeExport(jsonl([{ type: "meta", schema_version: 2 }]))).toThrow(
      /schema 2/,
    );
  });

  it("[P5-08] matches a URL to its route, dropping groups and query, preferring the static route over a catch-all", () => {
    const routes = [
      "/(customer)/(pages)/wallet/page",
      "/(customer)/(pages)/vault/[id]/page",
      "/(shop)/dashboard/[...rest]/page",
      "/(shop)/(pages)/dashboard/requests/page",
      "/page",
    ];
    expect(matchAnalyzeRoute("/wallet", routes)).toBe("/(customer)/(pages)/wallet/page");
    expect(matchAnalyzeRoute("/vault/0199-abc?x=1", routes)).toBe(
      "/(customer)/(pages)/vault/[id]/page",
    );
    expect(matchAnalyzeRoute("/dashboard/requests", routes)).toBe(
      "/(shop)/(pages)/dashboard/requests/page",
    );
    expect(matchAnalyzeRoute("/dashboard/unknown/deep", routes)).toBe(
      "/(shop)/dashboard/[...rest]/page",
    );
    expect(matchAnalyzeRoute("/", routes)).toBe("/page");
    expect(matchAnalyzeRoute("/nowhere", routes)).toBeNull();
  });

  it("[P5-08] names the npm package of a source path (scoped too), else the app folder", () => {
    expect(packageOf(REACT_DOM)).toBe("react-dom");
    expect(
      packageOf(
        "[project]/node_modules/.pnpm/@sentry+core@9/node_modules/@sentry/core/build/index.js",
      ),
    ).toBe("@sentry/core");
    expect(packageOf(WALLET)).toBe("app: src/features/wallet");
  });
});

describe("[P5-08] bundle report: per-route modules over the threshold", () => {
  const reasons = [[/^react-dom$/, "framework runtime (React DOM)"]] as const;

  it("[P5-08] counts only the measured initial chunks (a lazy chunk is left out) and lists modules over 20 KB with their reason", () => {
    const r = routeReport(WALLET_MEASURED, parseAnalyzeExport(EXPORT), reasons);
    expect(r.analyzeRoute).toBe("/(customer)/(pages)/wallet/page");
    expect(r.matchedChunks).toBe(2);
    expect(r.attribution).toBe("measured");
    expect(r.big.map((m) => [m.pkg, m.gzipBytes, m.reason])).toEqual([
      ["react-dom", 58 * KB, "framework runtime (React DOM)"],
      ["motion-dom", 22 * KB, null],
    ]);
    expect(r.packages.map((p) => p.pkg)).toEqual([
      "react-dom",
      "motion-dom",
      "app: src/features/wallet",
    ]);
  });

  it("[P5-08] a module of exactly 20 KB is not over; a route the analyzer doesn't know matches no chunk", () => {
    const at = routeReport(WALLET_MEASURED, parseAnalyzeExport(EXPORT), reasons, 22 * KB);
    expect(at.big.map((m) => m.pkg)).toEqual(["react-dom"]);
    const none = routeReport(
      { ...WALLET_MEASURED, url: "/nowhere" },
      parseAnalyzeExport(EXPORT),
      reasons,
    );
    expect(none.analyzeRoute).toBeNull();
    expect(none.matchedChunks).toBe(0);
    expect(none.big).toEqual([]);
  });

  it("[P5-08] renders the summary table and flags a big module without a reason as UNJUSTIFIED", () => {
    const md = renderReport([routeReport(WALLET_MEASURED, parseAnalyzeExport(EXPORT), reasons)]);
    expect(md).toContain("| wallet-50 (`/wallet`) | 90.0 KB | 2/2 | 2 |");
    expect(md).toContain("58.0 KB `" + REACT_DOM + "`: framework runtime (React DOM)");
    expect(md).toContain("22.0 KB `" + MOTION + "`: **UNJUSTIFIED**");
  });
});

describe("[P5-08] bundle report: the analyzer's own initial chunks when the names don't match", () => {
  it("[P5-08] other builds' chunk names → the route's initial client JS from the analyzer (no lazy, server or CSS output)", () => {
    const renamed: MeasuredRoute = {
      ...WALLET_MEASURED,
      chunks: [
        { url: "http://127.0.0.1:3100/_next/static/chunks/zz99.js", gzipBytes: 59 * KB },
        { url: "http://127.0.0.1:3100/_next/static/chunks/yy88.js", gzipBytes: 31 * KB },
      ],
    };
    const r = routeReport(renamed, parseAnalyzeExport(EXPORT), [[/^react-dom$/, "framework"]]);
    expect(r.matchedChunks).toBe(0);
    expect(r.attribution).toBe("analyzer");
    expect(r.analyzerChunks).toBe(2);
    expect(r.big.map((m) => m.pkg)).toEqual(["react-dom", "motion-dom"]);
    expect(r.packages.map((p) => [p.pkg, p.gzipBytes])).toEqual([
      ["react-dom", 58 * KB],
      ["motion-dom", 22 * KB],
      ["app: src/features/wallet", 9 * KB],
    ]);
    expect(renderReport([r])).toContain(
      "| wallet-50 (`/wallet`) | 90.0 KB | analyzer, 2 files | 2 |",
    );
  });
});
