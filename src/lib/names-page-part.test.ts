// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { namesPagePart } from "./names-page-part";

afterEach(() => {
  document.body.innerHTML = "";
});

it.each([
  ["#main", true],
  ["#caf%C3%A9", true],
  ["#café", true],
  ["#100%", true],
  ["#nowhere", false],
  ["#%E0%A4%A", false],
  ['#"]main', false],
  ["#", false],
  ["", false],
])("[P5-14] %s names a part of the page: %s", (hash, expected) => {
  for (const id of ["main", "café", "100%"])
    document.body.append(Object.assign(document.createElement("p"), { id }));
  expect(namesPagePart(hash)).toBe(expected);
});
