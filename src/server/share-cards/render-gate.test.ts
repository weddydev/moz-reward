import { describe, expect, it } from "vitest";
import { renderGate } from "./render-gate";

const deferred = () => {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
};

describe("[P3-14] share-card render gate (P3-D close security L4)", () => {
  it("runs at most `max` renders at once; the next is refused (null) without running, a freed slot is reused", async () => {
    const gate = renderGate(2);
    const [a, b] = [deferred(), deferred()];
    const first = gate.run(() => a.done.then(() => "a"));
    const second = gate.run(() => b.done.then(() => "b"));
    expect(gate.busy).toBe(2);
    let ran = false;
    expect(
      await gate.run(() => {
        ran = true;
        return Promise.resolve("c");
      }),
    ).toBeNull();
    expect(ran).toBe(false);
    a.release();
    expect(await first).toBe("a");
    expect(gate.busy).toBe(1);
    expect(await gate.run(() => Promise.resolve("d"))).toBe("d");
    b.release();
    expect(await second).toBe("b");
    expect(gate.busy).toBe(0);
  });

  it("a render that throws frees its slot", async () => {
    const gate = renderGate(1);
    await expect(gate.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(gate.busy).toBe(0);
    expect(await gate.run(() => Promise.resolve(1))).toBe(1);
  });

  it("refuses a cap below 1", () => {
    expect(() => renderGate(0)).toThrow(RangeError);
  });
});
