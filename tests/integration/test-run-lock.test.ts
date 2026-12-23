import path from "node:path";
import { describe, expect, it } from "vitest";
import { lockTestDatabases } from "../support/db";

/** KI-275: a second integration run on this machine fails at once instead of dropping this run's databases. */
describe("[P5-14] one integration run at a time per set of test databases", () => {
  it("this run holds its databases: another run is refused, and told whose they are", async () => {
    await expect(lockTestDatabases()).rejects.toThrow(
      new RegExp(
        `Another integration run is using the test databases \\(${path.basename(process.cwd())}, process \\d+\\)`,
      ),
    );
  });

  it("other databases are free (Stryker's runner processes each have their own), and freed when the run ends", async () => {
    const name = `lock_test_${String(process.pid)}`;
    const release = await lockTestDatabases(name);
    await expect(lockTestDatabases(name)).rejects.toThrow(/Another integration run/);
    await release();
    const again = await lockTestDatabases(name);
    await again();
  });
});
