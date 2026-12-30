// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { sayAgain } from "./say-again";

const heard = vi.fn();
const hear = (e: Event): void => {
  heard((e as CustomEvent<string>).detail);
};
document.addEventListener("say", hear);
afterEach(() => {
  heard.mockClear();
});

it("[P5-14] the same outcome again is said again; a new one is left to the status that shows it", () => {
  expect(sayAgain("Link copied.", "")).toBe("Link copied.");
  expect(sayAgain("Couldn't copy.", "Link copied.")).toBe("Couldn't copy.");
  expect(sayAgain("", "")).toBe("");
  expect(heard).not.toHaveBeenCalled();
  expect(sayAgain("Link copied.", "Link copied.")).toBe("Link copied.");
  expect(heard.mock.calls).toEqual([["Link copied."]]);
});
