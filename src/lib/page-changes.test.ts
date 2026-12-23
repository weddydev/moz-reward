// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { onPageChange } from "./page-changes";

const stops: (() => void)[] = [];
const listen = (listener: Parameters<typeof onPageChange>[0]): (() => void) => {
  const stop = onPageChange(listener);
  stops.push(stop);
  return stop;
};
/** Mutation observers report on a microtask. */
const change = async (): Promise<void> => {
  document.body.append(document.createElement("p"));
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("[P5-14] one observer tells every listener, in the order they came, and stops with the last", async () => {
  const observe = vi.spyOn(MutationObserver.prototype, "observe");
  const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
  const heard: string[] = [];
  const stopA = listen((r) => heard.push(`a${String(r[0]?.addedNodes.length)}`));
  const stopB = listen(() => heard.push("b"));
  await change();
  expect(heard).toEqual(["a1", "b"]);
  stopA();
  await change();
  expect(heard).toEqual(["a1", "b", "b"]);
  expect(disconnect).not.toHaveBeenCalled();
  stopB();
  await change();
  expect(heard).toHaveLength(3);
  expect(observe).toHaveBeenCalledTimes(1);
  expect(disconnect).toHaveBeenCalledTimes(1);

  listen(() => heard.push("again"));
  await change();
  expect(heard.at(-1)).toBe("again");
});

it("[P5-14] a listener that throws is reported, and the others still hear", async () => {
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  const bug = new Error("bug");
  const after = vi.fn();
  listen(() => {
    throw bug;
  });
  listen(after);
  await change();
  expect(reported).toHaveBeenCalledExactlyOnceWith(bug);
  expect(after).toHaveBeenCalledTimes(1);
});
