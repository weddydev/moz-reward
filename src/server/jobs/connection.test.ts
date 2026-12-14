import { Command, Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { DeadlineRedis, LIMITER_DEADLINE_MS } from "./connection";

/**
 * `DeadlineRedis` timing with fake timers (KI-324, P4-10 B; security design check 13 Dec conditions 1, 2, 6). ioredis's
 * own send is stubbed, so no socket is opened: `super.sendCommand` just hands back the command's promise.
 */
describe("[P4-10] DeadlineRedis arms one deadline per command (KI-324)", () => {
  let redis: DeadlineRedis;
  let send: MockInstance<Redis["sendCommand"]>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] });
    send = vi
      .spyOn(Redis.prototype, "sendCommand")
      .mockImplementation((command: Command) => command.promise as Promise<unknown>);
    redis = new DeadlineRedis({ lazyConnect: true });
  });

  afterEach(() => {
    redis.disconnect();
    vi.useRealTimers();
  });

  /** The command's outcome so far, without letting a rejection go unhandled. */
  const watch = (command: Command): { state: () => string } => {
    let state = "pending";
    command.promise.then(
      () => (state = "resolved"),
      (err: unknown) => (state = `rejected: ${(err as Error).message}`),
    );
    return { state: () => state };
  };

  it("an unanswered command is rejected with ioredis's own text at the deadline, not before", async () => {
    const command = new Command("incr", ["k"]);
    const w = watch(command);
    redis.sendCommand(command);
    await vi.advanceTimersByTimeAsync(LIMITER_DEADLINE_MS - 1);
    expect(w.state()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1); // the deadline's timer only queues the check for the next loop turn…
    expect(w.state()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1); // …which then rejects
    expect(w.state()).toBe("rejected: Command timed out");
  });

  it("a command answered before the deadline is never rejected, and its timers are cleared", async () => {
    const command = new Command("incr", ["k"]);
    const w = watch(command);
    redis.sendCommand(command);
    expect(vi.getTimerCount()).toBe(1);
    command.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(LIMITER_DEADLINE_MS * 2);
    expect(w.state()).toBe("resolved");
  });

  it("a command sent again (offline-queue flush, resend after a reconnect) keeps its first deadline", async () => {
    const command = new Command("incr", ["k"]);
    const w = watch(command);
    redis.sendCommand(command);
    await vi.advanceTimersByTimeAsync(400);
    redis.sendCommand(command);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(LIMITER_DEADLINE_MS - 400 + 1);
    expect(w.state()).toBe("rejected: Command timed out");
  });

  it("a command ioredis already refused (connection closed) arms nothing", async () => {
    send.mockImplementation((command: Command) => {
      command.reject(new Error("Connection is closed."));
      return command.promise as Promise<unknown>;
    });
    const command = new Command("incr", ["k"]);
    const w = watch(command);
    redis.sendCommand(command);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.state()).toBe("rejected: Connection is closed.");
  });
});
