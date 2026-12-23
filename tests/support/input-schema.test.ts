import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inputSchemaProblems, regexIsBounded } from "./input-schema";

const problems = (s: z.ZodType): string[] =>
  inputSchemaProblems(s).map((p) => `${p.path}: ${p.problem}`);
const NO_MAX = "string without an upper bound";
const NO_MIN_N = "number without a minimum";
const NO_MAX_N = "number without a maximum";
const LOOSE = "object accepts unknown keys";
const S = z.string();

describe("[P5-14] input schema walker (C-231, SECURITY §4)", () => {
  it.each<[string, z.ZodType, string[]]>([
    ["a stripping object", z.object({ a: z.boolean() }), [`(root): ${LOOSE}`]],
    ["a loose object", z.looseObject({}), [`(root): ${LOOSE}`]],
    ["a catchall", z.strictObject({}).catchall(z.number()), [`(root): ${LOOSE}`]],
    ["a plain string", z.strictObject({ a: S }), [`a: ${NO_MAX}`]],
    ["min only", z.strictObject({ a: S.min(3) }), [`a: ${NO_MAX}`]],
    ["a coerced string", z.strictObject({ a: z.coerce.string() }), [`a: ${NO_MAX}`]],
    ["an email with no max", z.strictObject({ a: z.email() }), [`a: ${NO_MAX}`]],
    ["a date-time (open fraction)", z.strictObject({ a: z.iso.datetime() }), [`a: ${NO_MAX}`]],
    ["a url with no max", z.strictObject({ a: z.url() }), [`a: ${NO_MAX}`]],
    ["an open regex", z.strictObject({ a: S.regex(/^[a-z]+$/) }), [`a: ${NO_MAX}`]],
    [
      "a nested object",
      z.strictObject({ a: z.strictObject({ b: z.object({ c: S }) }) }),
      [`a.b: ${LOOSE}`, `a.b.c: ${NO_MAX}`],
    ],
    [
      "an array",
      z.strictObject({ a: z.array(S) }),
      ["a: array without an upper bound", `a[]: ${NO_MAX}`],
    ],
    [
      "a union",
      z.union([z.strictObject({ a: S }), z.object({})]),
      [`a: ${NO_MAX}`, `(root): ${LOOSE}`],
    ],
    [
      "a discriminated union",
      z.discriminatedUnion("k", [
        z.strictObject({ k: z.literal("x") }),
        z.object({ k: z.literal("y") }),
      ]),
      [`(root): ${LOOSE}`],
    ],
    [
      "a record",
      z.record(S.max(5), S),
      ["(root): record whose keys aren't a fixed set", `{}: ${NO_MAX}`],
    ],
    [
      "an intersection",
      z.intersection(z.strictObject({ a: S }), z.object({})),
      [`a: ${NO_MAX}`, `(root): ${LOOSE}`],
    ],
    [
      "a tuple",
      z.tuple([S], S.max(1)),
      [`[0]: ${NO_MAX}`, "(root): tuple with an open-ended rest"],
    ],
    ["a set", z.set(S.max(2)), ["(root): set without an upper bound"]],
    ["a map", z.map(S.max(2), S.max(2)), ["(root): map without an upper bound"]],
    ["optional", z.strictObject({ a: S.optional() }), [`a: ${NO_MAX}`]],
    ["nullable", z.strictObject({ a: S.nullable() }), [`a: ${NO_MAX}`]],
    ["default", z.strictObject({ a: S.default("") }), [`a: ${NO_MAX}`]],
    ["catch", z.strictObject({ a: S.catch("") }), [`a: ${NO_MAX}`]],
    ["readonly", z.strictObject({ a: S.readonly() }), [`a: ${NO_MAX}`]],
    ["a transform", z.strictObject({ a: S.transform((v) => v.slice(0, 5)) }), [`a: ${NO_MAX}`]],
    [
      "a pipe bounded only after it",
      z.strictObject({ a: S.transform((v) => v.trim()).pipe(S.max(5)) }),
      [`a: ${NO_MAX}`],
    ],
    ["preprocess", z.strictObject({ a: z.preprocess((v) => v, S) }), [`a: ${NO_MAX}`]],
    ["lazy", z.strictObject({ a: z.lazy(() => S) }), [`a: ${NO_MAX}`]],
    [
      "a refined object",
      z.object({ a: S }).refine(() => true),
      [`(root): ${LOOSE}`, `a: ${NO_MAX}`],
    ],
    ["a plain number", z.strictObject({ a: z.number() }), [`a: ${NO_MIN_N}`, `a: ${NO_MAX_N}`]],
    ["an int", z.strictObject({ a: z.int() }), [`a: ${NO_MIN_N}`, `a: ${NO_MAX_N}`]],
    ["a number with no max", z.strictObject({ a: z.number().min(0) }), [`a: ${NO_MAX_N}`]],
    ["a positive number", z.strictObject({ a: z.coerce.number().positive() }), [`a: ${NO_MAX_N}`]],
    ["a number with no min", z.strictObject({ a: z.number().max(5) }), [`a: ${NO_MIN_N}`]],
    [
      "an infinite max",
      z.strictObject({ a: z.number().min(0).max(Number.POSITIVE_INFINITY) }),
      [`a: ${NO_MAX_N}`],
    ],
    ["a bigint", z.bigint().min(0n), ["(root): bigint without a maximum"]],
    [
      "unknown",
      z.strictObject({ a: z.unknown() }),
      ["a: `unknown` accepts input this sweep can't bound"],
    ],
    ["any", z.any(), ["(root): `any` accepts input this sweep can't bound"]],
    ["custom", z.custom<string>(), ["(root): `custom` accepts input this sweep can't bound"]],
  ])("catches %s", (_name, schema, expected) => {
    expect(problems(schema)).toEqual(expected);
  });

  it("passes strict, bounded schemas in every form", () => {
    type Tree = { name: string; kids: Tree[] };
    const tree: z.ZodType<Tree> = z.lazy(() =>
      z.strictObject({ name: S.max(5), kids: z.array(tree).max(3) }),
    );
    const good = z
      .strictObject({
        id: z.uuid(),
        day: z.iso.date(),
        name: S.trim().min(1).max(80),
        code: S.regex(/^[A-Z0-9]{6}$/),
        pin: S.length(6),
        kind: z.enum(["a", "b"]),
        n: z.coerce.number().int().min(0).max(9),
        ratio: z.number().gt(0).lt(1).nullable(),
        big: z.bigint().min(0n).max(9n),
        tags: z.array(S.max(5)).max(10).optional(),
        pair: z.tuple([S.max(2), z.int().min(-1).max(1)]),
        by: z.partialRecord(z.enum(["mon", "tue"]), S.max(5)),
        email: z.preprocess((v) => v, z.email().max(254)),
        cleaned: S.max(9)
          .transform((v) => v.trim())
          .pipe(S.min(1)),
        tree,
      })
      .superRefine(() => undefined);
    expect(problems(good)).toEqual([]);
  });

  it.each<[RegExp, boolean]>([
    [/^[A-Z]{6}$/, true],
    [/^(?:a|b)\+?$/, true],
    [/^[*+]{1,3}$/, true],
    [/^\p{L}{1,4}$/u, true],
    [/[A-Z]{6}/, false],
    [/^a|b$/, false],
    [/^a{2,}$/, false],
    [/^a*$/, false],
    [/^a$/m, false],
    [/^a\$/, false],
  ])("knows whether %s has a longest match: %s", (re, bounded) => {
    expect(regexIsBounded(re)).toBe(bounded);
  });
});
