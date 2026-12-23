import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  liveRecoveries,
  phoneHashState,
  RehashError,
  rehashPhones,
  rehashPreflight,
} from "@/server/jobs/rehash";
import type * as RehashModule from "@/server/jobs/rehash";
import { lookupKeyId } from "@/server/security/key-rotation";
import { PURPOSES } from "@/server/security/keys";
import { keysRehashMain } from "./keys-rehash-main";

vi.mock("@/server/jobs/rehash", async (importOriginal) => ({
  ...(await importOriginal<typeof RehashModule>()),
  liveRecoveries: vi.fn(),
  phoneHashState: vi.fn(),
  rehashPhones: vi.fn(),
  rehashPreflight: vi.fn(),
}));

/** P5-14 fu-A-rehash: arguments, exit codes and lines of `pnpm keys:rehash`; the job itself runs in integration. */
const ID = lookupKeyId();

async function run(...argv: string[]) {
  const log: string[] = [];
  const error: string[] = [];
  const prepare = vi.fn(() => Promise.resolve());
  const code = await keysRehashMain(
    argv,
    { log: (l) => log.push(l), error: (l) => error.push(l) },
    prepare,
  );
  return { code, log, error, prepare };
}

beforeEach(() => {
  vi.mocked(rehashPreflight).mockReset().mockResolvedValue(undefined);
  vi.mocked(phoneHashState).mockReset().mockResolvedValue({ phones: 7, stale: 3 });
  vi.mocked(liveRecoveries).mockReset().mockResolvedValue({ open: 2, approved: 1 });
  vi.mocked(rehashPhones)
    .mockReset()
    .mockResolvedValue({ lookupKeyId: ID, rehashed: 3, batches: 2, phones: 7, left: 0 });
});

describe("[P5-14] keys:rehash command line", () => {
  it.each([
    ["--batch-size", "0"],
    ["--batch-size", "5001"],
    ["--batch-size", "1.5"],
    ["--batch-size", "x"],
    ["--batch-size", ""],
    ["--dry"],
    ["now"],
  ])("refuses %s %s with exit code 2 before it opens a database", async (...argv) => {
    const r = await run(...argv);
    expect(r.code).toBe(2);
    expect(r.prepare).not.toHaveBeenCalled();
    expect(rehashPreflight).not.toHaveBeenCalled();
    expect(rehashPhones).not.toHaveBeenCalled();
  });

  it("a run prints the key id, the counts and the live recoveries, and exits 0", async () => {
    const r = await run("--batch-size", "50");
    expect(r.code).toBe(0);
    expect(rehashPhones).toHaveBeenCalledWith({ batchSize: 50 });
    const text = r.log.join("\n");
    expect(text).toContain(`lookup key id "${ID}"`);
    expect(text).toContain("open=2 approved=1");
    expect(text).toContain("re-hashed 3 phone(s) in 2 batch(es)");
    expect(r.log.at(-1)).toContain("PASS");
    expect(r.error).toEqual([]);
  });

  it("a dry run writes nothing, prints what every purpose of the key goes through, and exits 0", async () => {
    const r = await run("--dry-run");
    expect(r.code).toBe(0);
    expect(rehashPhones).not.toHaveBeenCalled();
    const text = r.log.join("\n");
    for (const p of PURPOSES) expect(text).toContain(`${p}: `);
    expect(text).toContain("3 of 7 phone(s) are hashed with another key");
    expect(r.log.at(-1)).toContain("dry run, nothing changed");
  });

  it("exits 1 when phones are left on another key, or the job stops", async () => {
    vi.mocked(rehashPhones).mockResolvedValueOnce({
      lookupKeyId: ID,
      rehashed: 3,
      batches: 6,
      phones: 7,
      left: 1,
    });
    const left = await run();
    expect(left.code).toBe(1);
    expect(left.error.join("\n")).toContain("FAIL, 1 phone(s)");

    vi.mocked(rehashPhones).mockRejectedValueOnce(new RehashError("a value does not open"));
    const stopped = await run();
    expect(stopped.code).toBe(1);
    expect(stopped.error.join("\n")).toContain("STOPPED, a value does not open");

    vi.mocked(phoneHashState).mockRejectedValueOnce(new RehashError("a value does not open"));
    expect((await run("--dry-run")).code).toBe(1);
    vi.mocked(rehashPreflight).mockRejectedValueOnce(new RehashError("not listed"));
    expect((await run("--dry-run")).code).toBe(1);
  });

  it("leaves any other failure to the caller, which prints a redacted summary", async () => {
    vi.mocked(rehashPhones).mockRejectedValueOnce(new Error("connection lost"));
    await expect(run()).rejects.toThrow("connection lost");
  });
});
