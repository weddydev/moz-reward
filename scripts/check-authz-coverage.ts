/**
 * Authorisation coverage (P0-07, SECURITY §3), part of `pnpm lint` and so of CI. Every exported server action
 * (`export const x = defineAction(…)`) and every route handler (an exported GET/POST/PUT/PATCH/DELETE in
 * `src/app/**\/route.ts`) must have an `authzMatrix("<name>", …)` entry in `tests/authz/*.authz.test.ts`.
 * Route entries are named "<METHOD> <path>", e.g. `authzMatrix("POST /api/uploads", …)`.
 * Parsed with the TypeScript AST, so comments, strings and re-exports can't fool it.
 *
 * Portal pages (P0-12): every `page.tsx` under `src/app/(customer)`, `(shop)` or `(admin)` must call its
 * portal's gate (`gateCustomerRoute` / `gateShopRoute` / `gateAdminRoute`) with a literal path from the route
 * table. `tests/authz/routes.authz.test.ts` runs the matrix over the whole table, and
 * `src/features/portal/pages.test.ts` keeps the pages on disk and the table in step, so a page can't exist
 * without a gate and a matrix entry.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { PORTAL_ROUTES, type Portal } from "../src/features/portal/routes";
import { isDirectRun } from "../src/lib/is-direct-run";

const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** Route files that are deliberately outside the matrix, with the reason. Keep this list short. */
export const EXEMPT_ROUTES: Readonly<Record<string, string>> = {
  "src/app/.well-known/assetlinks.json/route.ts":
    "public by design: names our Android app and its certificates' public fingerprints, no session, no user data (tests/integration/asset-links.test.ts)",
  "src/app/shop.webmanifest/route.ts":
    "public by design: the shop app's web app manifest (DI-06), a constant, no session, no user data (src/lib/shop-manifest.test.ts)",
  "src/app/api/auth/[...all]/route.ts":
    "Better Auth's own handler; its endpoints are guarded by the hooks in src/server/auth/auth.ts (P0-06 tests)",
  "src/app/dev-cdn/[...key]/route.ts":
    "local/test twin of the public cdn. origin: serves only processed `public/` images (public by design, like the real CDN), read-only, 404 on staging/production (tests/integration/dev-cdn.test.ts)",
  "src/app/api/health/live/route.ts":
    "public liveness probe: no session, no data, constant body (tests/integration/health.test.ts)",
  "src/app/api/health/ready/route.ts":
    "public readiness probe: status only; detail needs the HEALTH_TOKEN header, no session or user data (tests/integration/health.test.ts)",
  "src/app/api/health/worker/route.ts":
    "public worker liveness probe for UptimeRobot: status only, no data (tests/integration/health.test.ts)",
  "src/app/api/monitoring/route.ts":
    "Sentry tunnel for the browser SDK: anonymous by design (errors on signed-out pages too); same-origin, size and per-IP limits, our DSN only, no user data stored (tests/integration/sentry-tunnel.test.ts)",
  "src/app/api/sign-in/confirm/route.ts":
    "anonymous sign-in step: the email link's token is the credential; same-origin check + auth rate limit, then Better Auth's own verify (tests/integration/link-confirm.test.ts)",
  "src/app/api/test/[action]/route.ts":
    "test-only API: 404 for every method unless APP_ENV=test (tests/integration/test-api.test.ts)",
  "src/app/.well-known/security.txt/route.ts":
    "public RFC 9116 file: no session, no data, committed config only; 404 outside production (src/app/.well-known/security.txt/route.test.ts)",
};

/** An endpoint; `problem` is set when it can never be valid (e.g. a server action outside the template). */
export type Entry = { name: string; file: string; problem?: string };

const NOT_TEMPLATE =
  'exported from a "use server" file but not `export const x = defineAction(…)`: every export there is a callable server action';

const hasUseServer = (statements: ts.NodeArray<ts.Statement>): boolean =>
  statements.some(
    (st) =>
      ts.isExpressionStatement(st) &&
      ts.isStringLiteral(st.expression) &&
      st.expression.text === "use server",
  );

/** Functions with their own "use server" directive (inline server actions), anywhere in the file. */
function inlineServerActions(sf: ts.SourceFile, file: string): Entry[] {
  const out: Entry[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionLike(node) &&
      "body" in node &&
      node.body &&
      ts.isBlock(node.body) &&
      hasUseServer(node.body.statements)
    ) {
      const name = node.name && ts.isIdentifier(node.name) ? node.name.text : "anonymous function";
      out.push({
        name: `inline "use server" in ${name}`,
        file,
        problem:
          'inline server actions bypass the action template; move it to a "use server" file as defineAction',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const isExported = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

const calls = (init: ts.Expression | undefined, fn: string): boolean =>
  !!init &&
  ts.isCallExpression(init) &&
  ts.isIdentifier(init.expression) &&
  init.expression.text === fn;

/** URL path of an App Router route file: route groups dropped, dynamic segments kept. */
export function routePath(file: string): string {
  const rel = file
    .replace(/\\/g, "/")
    .replace(/^src\/app/, "")
    .replace(/\/route\.tsx?$/, "");
  const segments = rel.split("/").filter((s) => s && !/^\(.*\)$/.test(s));
  return `/${segments.join("/")}`;
}

/** Actions and route handlers exported by one source file. */
export function exportedEndpoints(file: string, source: string): Entry[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const isRoute = /(^|\/)route\.tsx?$/.test(file.replace(/\\/g, "/"));
  const serverFile = hasUseServer(sf.statements);
  const out: Entry[] = [];
  for (const stmt of sf.statements) {
    if (serverFile && ts.isExportDeclaration(stmt)) {
      // `export { a }` / `export * from` in a server file can't be checked as defineAction.
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : "?";
      const names =
        stmt.exportClause && ts.isNamedExports(stmt.exportClause)
          ? stmt.exportClause.elements.map((el) => el.name.text)
          : [`* from ${spec}`];
      for (const name of names) out.push({ name, file, problem: NOT_TEMPLATE });
      continue;
    }
    if (!isExported(stmt)) continue;
    const names: Array<{ name: string; init?: ts.Expression }> = [];
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name))
          names.push({ name: d.name.text, ...(d.initializer ? { init: d.initializer } : {}) });
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      names.push({ name: stmt.name.text });
    }
    for (const { name, init } of names) {
      if (isRoute && HTTP_METHODS.has(name)) out.push({ name: `${name} ${routePath(file)}`, file });
      else if (calls(init, "defineAction")) out.push({ name, file });
      else if (serverFile) out.push({ name, file, problem: NOT_TEMPLATE });
    }
  }
  return [...out, ...inlineServerActions(sf, file)];
}

const PORTAL_GATE: Record<Portal, string> = {
  customer: "gateCustomerRoute",
  shop: "gateShopRoute",
  admin: "gateAdminRoute",
};
const PORTAL_GROUP = /^src\/app\/\((customer|shop|admin)\)\//;
const GATE_NAMES = new Set(Object.values(PORTAL_GATE));

/** URL of an App Router page file: route groups dropped, `page.tsx` dropped. */
export function pagePath(file: string): string {
  const segments = file
    .replace(/\\/g, "/")
    .replace(/^src\/app/, "")
    .replace(/\/page\.tsx?$/, "")
    .split("/")
    .filter((seg) => seg && !/^\(.*\)$/.test(seg));
  return `/${segments.join("/")}`;
}

/** The function a module default-exports (`export default function …` or `export default name`). */
function defaultExportedFunction(sf: ts.SourceFile): ts.FunctionLikeDeclaration | null {
  const byName = new Map<string, ts.FunctionLikeDeclaration>();
  let exported: ts.FunctionLikeDeclaration | null = null;
  let exportedName: string | null = null;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st)) {
      const mods = ts.getModifiers(st) ?? [];
      if (
        mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      ) {
        exported = st;
      }
      if (st.name) byName.set(st.name.text, st);
    }
    if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression))
      exportedName = st.expression.text;
  }
  return exported ?? (exportedName ? (byName.get(exportedName) ?? null) : null);
}

/** `await gateX("…")` calls that are statements of the function body itself (not nested in a branch). */
function topLevelGateCalls(fn: ts.FunctionLikeDeclaration): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  if (!fn.body || !ts.isBlock(fn.body)) return out;
  for (const st of fn.body.statements) {
    const exprs: ts.Expression[] = [];
    if (ts.isExpressionStatement(st)) exprs.push(st.expression);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (d.initializer) exprs.push(d.initializer);
    }
    for (const e of exprs) {
      if (!ts.isAwaitExpression(e) || !ts.isCallExpression(e.expression)) continue;
      const callee = e.expression.expression;
      if (!ts.isIdentifier(callee) || !GATE_NAMES.has(callee.text)) continue;
      const arg = e.expression.arguments[0];
      out.push({ name: callee.text, path: arg && ts.isStringLiteralLike(arg) ? arg.text : "" });
    }
  }
  return out;
}

/**
 * Problems with one page file, or null. A page in a portal group must, at the top of its default export,
 * `await` its portal's gate with **its own** path (a `[...rest]` catch-all: the portal root), and that path
 * must be in the route table. A page outside the portal groups must not live at a portal URL (it would get no
 * layout gate).
 */
export function portalPageProblem(file: string, source: string): string | null {
  const norm = file.replace(/\\/g, "/");
  if (!/^src\/app\/(?:.*\/)?page\.tsx?$/.test(norm)) return null;
  let url = pagePath(norm);
  const group = PORTAL_GROUP.exec(norm);
  if (!group) {
    const clash = PORTAL_ROUTES.find((r) => url === r.path || url.startsWith(`${r.path}/`));
    return clash
      ? `${url} is a ${clash.portal} portal URL outside the (${clash.portal}) route group: it would get no layout gate`
      : null;
  }
  const portal = group[1] as Portal;
  const gate = PORTAL_GATE[portal];
  if (url.endsWith("/[...rest]")) url = url.slice(0, -"/[...rest]".length);
  if (!PORTAL_ROUTES.some((r) => r.portal === portal && r.path === url)) {
    return `${url} is not a route of the ${portal} portal in src/features/portal/routes.ts`;
  }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const wrong = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      GATE_NAMES.has(node.expression.text) &&
      node.expression.text !== gate
    ) {
      wrong.add(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (wrong.size > 0) return `calls ${[...wrong].join(", ")}; a ${portal} page calls ${gate}`;
  const fn = defaultExportedFunction(sf);
  const calls = fn ? topLevelGateCalls(fn) : [];
  if (!calls.some((c) => c.name === gate && c.path === url)) {
    return `must \`await ${gate}("${url}")\` at the top of its default export, before rendering (its own path: the returnTo and the roles)`;
  }
  return null;
}

/** Names given to `authzMatrix("…", …)` calls in matrix files. */
export function matrixNames(source: string): Set<string> {
  const sf = ts.createSourceFile("m.ts", source, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "authzMatrix" &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      names.add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Endpoints with no matrix entry (exempt route files skipped). */
export function uncovered(root: string): Entry[] {
  const rel = (f: string) => path.relative(root, f).replace(/\\/g, "/");
  const endpoints = walk(path.join(root, "src"))
    .filter((f) => !(rel(f) in EXEMPT_ROUTES))
    .flatMap((f) => exportedEndpoints(rel(f), readFileSync(f, "utf8")));
  const matrix = new Set<string>();
  for (const f of readdirSync(path.join(root, "tests", "authz"))) {
    if (!f.endsWith(".authz.test.ts")) continue;
    for (const n of matrixNames(readFileSync(path.join(root, "tests", "authz", f), "utf8")))
      matrix.add(n);
  }
  const pages: Entry[] = walk(path.join(root, "src", "app")).flatMap((f) => {
    const problem = portalPageProblem(rel(f), readFileSync(f, "utf8"));
    return problem ? [{ name: "portal page", file: rel(f), problem }] : [];
  });
  return [...endpoints.filter((e) => e.problem !== undefined || !matrix.has(e.name)), ...pages];
}

function main(): void {
  const missing = uncovered(process.cwd());
  if (missing.length > 0) {
    console.error(
      `[authz] ${String(missing.length)} endpoint(s) outside the action template or without an authzMatrix entry in tests/authz/*.authz.test.ts:\n` +
        missing
          .map((m) => `  - ${m.name}  (${m.file})${m.problem ? `: ${m.problem}` : ""}`)
          .join("\n"),
    );
    process.exit(1);
  }
}

if (isDirectRun(import.meta.url)) main();
