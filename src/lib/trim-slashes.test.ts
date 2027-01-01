import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "./trim-slashes";

describe("[P5-14] trimTrailingSlashes", () => {
  it("[P5-14] drops every trailing slash and nothing else", () => {
    for (const [path, want] of [
      ["/a/", "/a"],
      ["/a//", "/a"],
      ["/a", "/a"],
      ["/", ""],
      ["", ""],
      ["//a//b/", "//a//b"],
    ] as const)
      expect(trimTrailingSlashes(path), path).toBe(want);
  });
});
