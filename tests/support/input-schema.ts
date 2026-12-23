import type { z } from "zod";

/**
 * SECURITY §4 for one Zod input schema (C-231, SECURITY_REPORT 4.1): every object refuses unknown keys and every
 * string, array, record, map and set has an upper bound, and every number a minimum and a maximum. It walks what the caller may send (a pipe's input side), and
 * fails closed: a Zod type it doesn't know is a problem, so a new Zod feature has to be judged here first.
 */
export type SchemaProblem = { path: string; problem: string };

type Def = z.core.$ZodTypeDef & Record<string, unknown>;
type AnySchema = z.core.$ZodType;

const defOf = (s: AnySchema): Def => s._zod.def as Def;

/** Types that carry no caller-sized value: a fixed set of values, a date, a boolean. */
const SCALARS = new Set([
  "boolean",
  "date",
  "null",
  "undefined",
  "void",
  "never",
  "nan",
  "literal",
  "enum",
]);

const WRAPPERS = new Set([
  "optional",
  "nullable",
  "default",
  "prefault",
  "nonoptional",
  "readonly",
  "catch",
  "success",
]);

/**
 * True when a string matching `re` has a finite longest length: anchored at both ends, with no `*`, `+` or `{n,}`,
 * no top-level `|` (it would leave one side unanchored) and no `m` flag (it would let `^`/`$` match inside).
 */
export function regexIsBounded(re: RegExp): boolean {
  if (re.flags.includes("m")) return false;
  // Escapes and character classes become one plain letter, so their contents can't look like syntax.
  const src = re.source.replace(/\\(?:[pPu]\{[^}]*\}|.)/g, "a").replace(/\[[^\]]*\]/g, "a");
  if (!src.startsWith("^") || !src.endsWith("$")) return false;
  if (/[*+]|\{\d+,\}/.test(src)) return false;
  let depth = 0;
  for (const ch of src) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "|" && depth === 0) return false;
  }
  return true;
}

type CheckDef = {
  check?: string;
  maximum?: unknown;
  length?: unknown;
  pattern?: unknown;
  value?: unknown;
};

/** The schema's own checks. A string format (`z.uuid()`) is a check too, held on the schema itself. */
const checksOf = (s: AnySchema): CheckDef[] => [
  s._zod.def as CheckDef,
  ...(s._zod.def.checks ?? []).map((c) => c._zod.def as CheckDef),
];

/** `.max()` / `.length()` on strings and arrays; `.max()` / `.size()` on sets and maps. */
const hasMaximum = (s: AnySchema): boolean =>
  checksOf(s).some((c) => {
    if (c.check === "length_equals" || c.check === "size_equals") return true;
    return (
      (c.check === "max_length" || c.check === "max_size") &&
      typeof c.maximum === "number" &&
      Number.isFinite(c.maximum)
    );
  });

const stringIsBounded = (s: AnySchema): boolean =>
  hasMaximum(s) ||
  checksOf(s).some((c) => c.pattern instanceof RegExp && regexIsBounded(c.pattern));

/** A finite `.min()` / `.gt()` (`greater_than`) or `.max()` / `.lt()` (`less_than`). `.int()`'s own ±2^53 isn't one. */
const hasLimit = (s: AnySchema, check: "greater_than" | "less_than"): boolean =>
  checksOf(s).some(
    (c) =>
      c.check === check &&
      (typeof c.value === "bigint" || (typeof c.value === "number" && Number.isFinite(c.value))),
  );

/** Every problem in `schema`, each with the path to it (`shop.hours[].open`). Empty = strict and bounded. */
export function inputSchemaProblems(schema: AnySchema): SchemaProblem[] {
  const out: SchemaProblem[] = [];
  const seen = new Set<AnySchema>();

  const visit = (s: AnySchema, at: string): void => {
    if (seen.has(s)) return; // recursive (`z.lazy`) or shared: reported once
    seen.add(s);
    const def = defOf(s);
    const add = (problem: string): void => {
      out.push({ path: at === "" ? "(root)" : at, problem });
    };
    const type = def.type as string;

    if (SCALARS.has(type)) return;
    if (WRAPPERS.has(type)) {
      visit(def.innerType as AnySchema, at);
      return;
    }
    switch (type) {
      case "string":
        if (!stringIsBounded(s)) add("string without an upper bound");
        return;
      case "number":
      case "bigint":
        if (!hasLimit(s, "greater_than")) add(`${type} without a minimum`);
        if (!hasLimit(s, "less_than")) add(`${type} without a maximum`);
        return;
      case "template_literal":
        if (!regexIsBounded(s._zod.pattern as RegExp)) add("string without an upper bound");
        return;
      case "object": {
        const catchall = def.catchall as AnySchema | undefined;
        if (!catchall || defOf(catchall).type !== "never") add("object accepts unknown keys");
        for (const [key, child] of Object.entries(def.shape as Record<string, AnySchema>))
          visit(child, at === "" ? key : `${at}.${key}`);
        return;
      }
      case "array":
        if (!hasMaximum(s)) add("array without an upper bound");
        visit(def.element as AnySchema, `${at}[]`);
        return;
      case "tuple":
        for (const [i, item] of (def.items as AnySchema[]).entries())
          visit(item, `${at}[${String(i)}]`);
        if (def.rest) add("tuple with an open-ended rest");
        if (def.rest) visit(def.rest as AnySchema, `${at}[…]`);
        return;
      case "record":
        // A record's size is bounded only by its keys, so they must come from a fixed set.
        if (!["enum", "literal"].includes(defOf(def.keyType as AnySchema).type))
          add("record whose keys aren't a fixed set");
        visit(def.keyType as AnySchema, `${at}{key}`);
        visit(def.valueType as AnySchema, `${at}{}`);
        return;
      case "map":
        if (!hasMaximum(s)) add("map without an upper bound");
        visit(def.keyType as AnySchema, `${at}{key}`);
        visit(def.valueType as AnySchema, `${at}{}`);
        return;
      case "set":
        if (!hasMaximum(s)) add("set without an upper bound");
        visit(def.valueType as AnySchema, `${at}[]`);
        return;
      case "union":
        for (const option of def.options as AnySchema[]) visit(option, at);
        return;
      case "intersection":
        visit(def.left as AnySchema, at);
        visit(def.right as AnySchema, at);
        return;
      case "lazy":
        visit((def.getter as () => AnySchema)(), at);
        return;
      case "pipe": {
        // What the caller sends meets `in` first. A bare transform there (`z.preprocess`) checks nothing, so `out` does.
        const input = def.in as AnySchema;
        visit(defOf(input).type === "transform" ? (def.out as AnySchema) : input, at);
        return;
      }
      default:
        // any, unknown, custom, transform, file, promise, function, symbol: nothing here bounds what is sent.
        add(`\`${type}\` accepts input this sweep can't bound`);
    }
  };

  visit(schema, "");
  return out;
}
