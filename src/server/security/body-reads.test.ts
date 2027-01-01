import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * C-231 / SECURITY §4: a request body is read through `readBody` (or `readUrlencodedForm`), which counts it against
 * the handler's own cap. This finds every other read in the source: any `.text()`, `.json()`, `.formData()`,
 * `.arrayBuffer()`, `.blob()` or `.bytes()` call in server code, and any use of a request's `body` or readers
 * anywhere in `src`. Each has to be listed here with the reason it is safe.
 */

/** `<file>: <expression>` → why it is safe. An entry that no longer applies fails the test. */
const REVIEWED: Readonly<Record<string, string>> = {
  "src/server/security/body.ts: request.body": "the counted read itself",
  "src/app/api/test/[action]/route.ts: req.json()":
    "the E2E helper route: 404 unless the test API is on, which production and staging can't switch on",
  "src/server/auth/link-confirm.ts: new Response(…).formData()": "parses what readBody returned",
  "src/server/services/weekly-unsubscribe-route.ts: new Response(…).formData()":
    "parses what readBody returned",
  "src/server/auth/link-confirm.ts: res.clone().json()": "our own auth handler's answer",
  "src/server/security/turnstile.ts: res.json()": "Cloudflare's answer",
  "src/server/integrations/breach/index.ts: res.text()": "the breached-password service's answer",
  "src/server/integrations/email/index.ts: res.json()":
    "Mailjet's answer to our own send, under the send's timeout",
  "src/server/ops/provider-usage.ts: res.json()": "a provider's usage answer",
  "src/server/share-cards/render.tsx: res.arrayBuffer()": "our own image renderer's answer",
};

const READERS = new Set(["text", "json", "formData", "arrayBuffer", "blob", "bytes"]);
const SERVER = /^src\/(app|server|worker)\/|^src\/(proxy|instrumentation)\.ts$/;

/** `new Response(…)` whatever its arguments; anything else as written, on one line. */
function label(node: ts.Expression): string {
  if (ts.isParenthesizedExpression(node)) return label(node.expression);
  if (ts.isAwaitExpression(node)) return label(node.expression);
  if (ts.isNewExpression(node)) return `new ${node.expression.getText()}(…)`;
  return node.getText().replace(/\s+/g, " ");
}

/** `Request` or `NextRequest`, alone, in a union (`Request | undefined`) or picked from (`Pick<Request, "body">`). */
const isRequestType = (type: ts.TypeNode): boolean => {
  if (ts.isUnionTypeNode(type)) return type.types.some(isRequestType);
  if (!ts.isTypeReferenceNode(type)) return false;
  const name = type.typeName.getText();
  if (name === "Pick" || name === "Omit") return type.typeArguments?.some(isRequestType) ?? false;
  return /^(Next)?Request$/.test(name);
};

/**
 * False only when the file can't hold a finding, so it isn't parsed (parsing all of `src` passed 5 s on CI). A finding
 * is a request with a reader, `body` or a spread (`...rest`), or in server code a reader taken from anything.
 */
function mayRead(file: string, source: string): boolean {
  if (
    /\b(?:req|request|Request|NextRequest)\b/.test(source) &&
    /\b(?:text|json|formData|arrayBuffer|blob|bytes|body)\b|\.\.\./.test(source)
  )
    return true;
  return (
    SERVER.test(file) &&
    /(?:\.|\[\s*["'`])\s*(?:text|json|formData|arrayBuffer|blob|bytes)\b/.test(source)
  );
}

/** The raw body reads in one file, as `<receiver>.<name>` (with `()` when it is called). */
function bodyReads(file: string, source: string): string[] {
  if (!mayRead(file, source)) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const server = SERVER.test(file);
  const requests = new Set(["request", "req"]);
  const collect = (node: ts.Node): void => {
    if (
      (ts.isParameter(node) || ts.isVariableDeclaration(node)) &&
      ts.isIdentifier(node.name) &&
      node.type &&
      isRequestType(node.type)
    )
      requests.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const isRequest = (node: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))
      return isRequest(node.expression);
    if (ts.isIdentifier(node)) return requests.has(node.text);
    if (ts.isPropertyAccessExpression(node)) return ["request", "req"].includes(node.name.text);
    if (ts.isNewExpression(node)) return /^(Next)?Request$/.test(node.expression.getText());
    // request.clone()
    return (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "clone" &&
      isRequest(node.expression.expression)
    );
  };

  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : null;
    if (
      member !== null &&
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    ) {
      const called =
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node &&
        node.parent.arguments.length === 0;
      const reader = READERS.has(member);
      if (
        (isRequest(node.expression) && (reader || member === "body")) ||
        (server && reader && called)
      )
        out.push(`${label(node.expression)}.${member}${called ? "()" : ""}`);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isRequest(node.initializer)
    )
      for (const el of node.name.elements) {
        const name = (el.propertyName ?? el.name).getText();
        if (name === "body" || READERS.has(name) || el.dotDotDotToken)
          out.push(`{ ${name} } = ${label(node.initializer)}`);
      }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const root = path.resolve(import.meta.dirname, "../../..");
const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((f) => `src/${f.replace(/\\/g, "/")}`)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .sort();

describe("[P5-14] request bodies are read through readBody (C-231, SECURITY §4)", () => {
  it("every other body read is on the reviewed list", () => {
    const found = files.flatMap((file) =>
      bodyReads(file, readFileSync(path.join(root, file), "utf8")).map((r) => `${file}: ${r}`),
    );
    expect(found.filter((f) => !(f in REVIEWED))).toEqual([]);
    expect(Object.keys(REVIEWED).filter((r) => !found.includes(r))).toEqual([]); // no stale entry
  }, 30_000); // reads the whole of src (KI-127)

  it.each<[string, string, string[]]>([
    ["json()", "const f = (request: Request) => request.json();", ["request.json()"]],
    ["another name", "const f = async (r: NextRequest) => await r.text();", ["r.text()"]],
    ["a clone", "const f = (req: Request) => req.clone().formData();", ["req.clone().formData()"]],
    ["the stream", "const f = (r: Request) => r.body?.getReader();", ["r.body"]],
    ["a held request", "const f = (ctx: C) => ctx.request.body;", ["ctx.request.body"]],
    ["brackets", 'const f = (r: Request) => r["json"]();', ["r.json()"]],
    ["a method passed on", "const f = (r: Request) => r.json.bind(r);", ["r.json"]],
    ["destructuring", "const f = (r: Request) => { const { body } = r; };", ["{ body } = r"]],
    ["an untyped receiver", "const f = (x) => x.arrayBuffer();", ["x.arrayBuffer()"]],
    ["an optional request", "const f = (r?: Request | null) => r?.text();", ["r.text()"]],
    ["a picked request", 'const f = (r: Pick<Request, "body">) => r.body;', ["r.body"]],
    ["parsed input", "const f = (ctx: { request?: Request; body: B }) => ctx.body;", []],
    ["readBody", "const f = (r: Request) => readBody(r, 64);", []],
  ])("guard: finds %s", (_what, source, expected) => {
    expect(bodyReads("src/server/x.ts", source)).toEqual(expected);
  });

  it("guard: outside server code only a request's own body counts", () => {
    const source = "const f = async (r: Request, res: Response) => [await res.json(), r.json()];";
    expect(bodyReads("src/features/x/view.ts", source)).toEqual(["r.json()"]);
  });
});
