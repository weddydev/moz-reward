import { beforeEach, describe, expect, it, vi } from "vitest";
import { systemScope } from "@/server/authz/scope";

const repo = vi.hoisted(() => ({
  readSweepCandidates: vi.fn(),
  sweepInviteCredential: vi.fn(),
  clearClosedInviteAddresses: vi.fn(),
}));
vi.mock("@/server/repos/staff", () => repo);
const { sweepStaffInvites } = await import("./staff-invites-sweep");

const SCOPE = systemScope("test: the invite sweep");
const candidate = (n: number) => ({ inviteId: `i${String(n)}`, userId: `u${String(n)}` });

beforeEach(() => {
  vi.resetAllMocks();
  repo.clearClosedInviteAddresses.mockResolvedValue(0);
  repo.sweepInviteCredential.mockResolvedValue(true);
});

describe("[P5-14] the invite sweep with an account that can't be cleaned up", () => {
  it("[P5-14] the others and the addresses are still done, then the job fails", async () => {
    repo.readSweepCandidates.mockResolvedValue(Array.from({ length: 100 }, (_, n) => candidate(n)));
    repo.sweepInviteCredential.mockRejectedValueOnce(new Error("locked"));
    await expect(sweepStaffInvites(SCOPE)).rejects.toThrow("locked");
    expect(repo.sweepInviteCredential).toHaveBeenCalledTimes(100);
    expect(repo.readSweepCandidates).toHaveBeenCalledTimes(1); // a full batch, but no endless round
    expect(repo.clearClosedInviteAddresses).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] without a failure every batch is done and counted", async () => {
    repo.readSweepCandidates
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, n) => candidate(n)))
      .mockResolvedValueOnce([candidate(100)]);
    repo.clearClosedInviteAddresses.mockResolvedValueOnce(100).mockResolvedValueOnce(4);
    expect(await sweepStaffInvites(SCOPE)).toEqual({ removed: 101, kept: 0, cleared: 104 });
  });
});
