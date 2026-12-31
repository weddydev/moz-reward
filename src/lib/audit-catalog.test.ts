import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTIONS,
  AUDIT_CATALOG,
  AUDIT_CATEGORIES,
  AUDIT_ENTITIES,
  type AuditCatalogEntry,
  auditEntry,
  isAuditAction,
} from "./audit-catalog";

/*
 * The catalogue's static coverage (P2-15 plan §3, §11; design check LOW 5). An "audit entry" is an object literal
 * with an `action` property that is passed straight to a function whose name contains "audit" (audit, auditAs,
 * recordAudit, the jobs' auditSystem helpers) or returned by an action template's `audit:` option. Its `action` must be a string
 * literal (or a `? :` choosing between literals); the one exception is a forwarder: `action: <param>.action` inside a
 * function whose own parameters type that field `AuditAction` (or are the writer's `AuditEntry`), so TypeScript holds its callers to the catalogue and
 * this scan checks their literals.
 */

type Finding = { file: string; line: number; text: string };
type ScanResult = { actions: Map<string, string[]>; nonLiteral: Finding[] };

const nameOf = (n: ts.PropertyName | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : undefined;

const calleeName = (e: ts.Expression): string =>
  ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : "";

function literals(e: ts.Expression): string[] | null {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isParenthesizedExpression(e)) return literals(e.expression);
  if (ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) return literals(e.expression);
  if (ts.isConditionalExpression(e)) {
    const a = literals(e.whenTrue);
    const b = literals(e.whenFalse);
    return a && b ? [...a, ...b] : null;
  }
  return null;
}

/** `<param>.action` inside a function whose parameter list types `action: AuditAction`. */
function isTypedForward(e: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(e) || e.name.text !== "action") return false;
  if (!ts.isIdentifier(e.expression)) return false;
  const param = e.expression.text;
  const fn = ts.findAncestor(e.parent, ts.isFunctionLike);
  return (
    fn !== undefined &&
    fn.parameters.some((p) => {
      const type = p.type?.getText() ?? "";
      return (
        ts.isIdentifier(p.name) &&
        p.name.text === param &&
        (/\baction\??:\s*AuditAction\b/.test(type) || type === "AuditEntry")
      );
    })
  );
}

/** The object an action template's `audit: (input) => ({ … })` option returns. */
function isAuditOptionResult(n: ts.ObjectLiteralExpression): boolean {
  let at: ts.Node = n.parent;
  // Through `( … )` and either branch of `cond ? { … } : null`.
  while (ts.isParenthesizedExpression(at) || ts.isConditionalExpression(at)) at = at.parent;
  if (ts.isReturnStatement(at)) {
    const fn = ts.findAncestor(at, ts.isFunctionLike);
    if (!fn) return false;
    at = fn;
  }
  if (!ts.isArrowFunction(at) && !ts.isFunctionExpression(at)) return false;
  const prop = at.parent;
  return ts.isPropertyAssignment(prop) && nameOf(prop.name) === "audit";
}

function scanAuditSource(file: string, source: string, into: ScanResult): void {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) {
      const props = new Map(n.properties.map((p) => [nameOf(p.name), p] as const));
      const action = props.get("action");
      const parent = n.parent;
      const passedToAudit =
        ts.isCallExpression(parent) &&
        parent.arguments.includes(n) &&
        /audit/i.test(calleeName(parent.expression));
      if (action && (passedToAudit || isAuditOptionResult(n))) {
        const init = ts.isPropertyAssignment(action) ? action.initializer : undefined;
        const found = init ? literals(init) : null;
        if (found) {
          for (const a of found) into.actions.set(a, [...(into.actions.get(a) ?? []), file]);
        } else if (!(init && isTypedForward(init))) {
          into.nonLiteral.push({
            file,
            line: sf.getLineAndCharacterOfPosition(action.getStart()).line + 1,
            text: action.getText().slice(0, 80),
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

const ROOT = process.cwd();
/** Table definitions name columns `action` and `entity`; they are not audit entries. */
const SKIP = [join("src", "server", "db", "schema")];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return SKIP.includes(relative(ROOT, p)) ? [] : sourceFiles(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts") ? [p] : [];
  });
}

function scanRepo(): ScanResult {
  const result: ScanResult = { actions: new Map(), nonLiteral: [] };
  for (const p of sourceFiles(join(ROOT, "src"))) {
    scanAuditSource(relative(ROOT, p), readFileSync(p, "utf8"), result);
  }
  return result;
}

describe("[P2-15] audit catalogue: static coverage (design check LOW 5)", () => {
  const repo = scanRepo();

  it("every audit entry in src/ passes a literal action (or a typed forward)", () => {
    expect(repo.nonLiteral).toEqual([]);
  });

  it("every action written in src/ is in the catalogue", () => {
    const missing = [...repo.actions.keys()].filter((a) => !isAuditAction(a));
    expect(missing).toEqual([]);
  });

  it("every catalogue entry is written somewhere in src/", () => {
    const unused = AUDIT_ACTIONS.filter((a) => !repo.actions.has(a));
    expect(unused).toEqual([]);
  });

  it("a non-literal action fails the scan (fixture)", () => {
    const fixture: ScanResult = { actions: new Map(), nonLiteral: [] };
    scanAuditSource(
      "fixture.ts",
      [
        'const kind = "x";',
        'await audit(tx, { actor, action: `shop.${kind}`, entity: "shop" });',
        'await audit(tx, { actor, action: someAction, entity: "shop" });',
        "await auditSystem(tx, { action: pick(), entityId: id });",
        'await audit(tx, { actor, action: ok ? "shop.close" : "shop.restore", entity: "shop" });',
        "function fwd(entry: { action: string }) { return audit(tx, { action: entry.action }); }",
        "function typed(entry: { action: AuditAction }) { return audit(tx, { action: entry.action }); }",
        'defineAction({ audit: (input) => ({ action: input.kind, entity: "shop" }) });',
        'defineAction({ audit: () => { return { action: "shop.archive", entity: "shop" }; } });',
        'defineAction({ audit: (i, s, r) => (r.ok ? { action: "shop.close", entity: "shop" } : null) });',
        "const view = rows.map((r) => ({ action: r.action, entity: r.entity }));",
      ].join("\n"),
      fixture,
    );
    expect(fixture.nonLiteral.map((f) => f.line)).toEqual([2, 3, 4, 6, 8]);
    expect([...fixture.actions.keys()].sort()).toEqual([
      "shop.archive",
      "shop.close",
      "shop.restore",
    ]);
  });
});

describe("[P2-15] audit catalogue entries", () => {
  const entries = Object.entries(AUDIT_CATALOG as Record<string, AuditCatalogEntry>);

  it("has a label, a known category and well-formed names for every action", () => {
    for (const [action, e] of entries) {
      expect(action).toMatch(/^[a-z_]+(\.[a-z_-]+)+$/);
      expect(e.label.length).toBeGreaterThan(3);
      expect(Object.keys(AUDIT_CATEGORIES)).toContain(e.category);
      for (const k of e.freeText) expect(k).toMatch(/^[a-zA-Z]+$/);
    }
  });

  it("marks the SECURITY §12 categories as sensitive", () => {
    const sensitive = new Set(entries.filter(([, e]) => e.sensitive).map(([a]) => a));
    for (const a of [
      "auth.sign_in",
      "auth.sign_in_failed",
      "staff.role_changed",
      "admin.role_changed",
      "point_request.approve",
      "point_request.reject",
      "ledger.reverse",
      "redemption.confirmed",
      "offer.publish",
      "plan.transition",
      "payment.record",
      "customer.export_downloaded",
      "audit.export",
      "view_as.start",
      "admin.read",
      "system.sweep",
    ]) {
      expect(sensitive.has(a), a).toBe(true);
    }
  });

  it("shop.suspend / restore / close / social_link_removed keep their typed reason as free text", () => {
    for (const a of [
      "shop.suspend",
      "shop.restore",
      "shop.close",
      "shop.social_link_removed",
    ] as const) {
      expect(AUDIT_CATALOG[a].freeText).toEqual(["reason"]);
    }
  });

  it("gives a historical action a neutral entry and lists sorted, unique entities", () => {
    expect(auditEntry("old.action").label).toBe("old.action");
    expect(auditEntry("shop.close").label).toBe("Shop closed");
    expect(AUDIT_ENTITIES).toEqual([...new Set(AUDIT_ENTITIES)].sort());
    expect(AUDIT_ENTITIES).toContain("audit_logs");
  });
});
