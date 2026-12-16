import { describe, expect, it } from "vitest";
import { redactBoundValues } from "./bound-values";

describe("[P5-07] Drizzle's bound values are dropped whole, even when a value looks like a stack line (FOLLOWUPS L152)", () => {
  it("a message (no stack): everything after `params:` goes, newlines, indents and `at ` included", () => {
    const msg =
      "Failed query: select $1\nparams: Jane Doe,first line\n    at evil value\nlast line";
    expect(redactBoundValues(msg)).toBe("Failed query: select $1\nparams: [redacted]");
  });

  it("a stack: the values go up to the trailing frames; the frames stay", () => {
    const stack = [
      "Error: Failed query: select $1",
      "params: Jane Doe,    at not a frame",
      "    at Aisha Khan",
      "    at run (src/server/db.ts:10:5)",
      "    at async main (file:///app/cli.mjs:2:1)",
    ].join("\n");
    expect(redactBoundValues(stack)).toBe(
      [
        "Error: Failed query: select $1",
        "params: [redacted]",
        "    at run (src/server/db.ts:10:5)",
        "    at async main (file:///app/cli.mjs:2:1)",
      ].join("\n"),
    );
  });

  it("text without bound values is unchanged; the replacement can be chosen", () => {
    expect(redactBoundValues("plain\n    at x (a.ts:1:2)")).toBe("plain\n    at x (a.ts:1:2)");
    expect(redactBoundValues("q\nparams: a,b", "[gone]")).toBe("q\nparams: [gone]");
  });
});
