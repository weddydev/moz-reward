import { beforeEach, describe, expect, it, vi } from "vitest";
import { mintShopScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";

// The race and failure paths of the Staff services (P2-04) that a real database can't produce on demand: the
// database's own wall errors mapped to the owner's words, a failed invite email, a re-send racing a revoke. The
// walls themselves and every ordinary path run against Postgres in tests/integration/staff.test.ts.

const repos = vi.hoisted(() => ({
  insertInvite: vi.fn(),
  lockOpenInviteFor: vi.fn(),
  lockTeamMember: vi.fn(),
  lockTeamMemberByUser: vi.fn(),
  readInvite: vi.fn(),
  readInviteSender: vi.fn(),
  readOpenInvites: vi.fn(),
  readTeam: vi.fn(),
  revokeInviteRow: vi.fn(),
  rotateInviteToken: vi.fn(),
  teamMemberByEmail: vi.fn(),
  updateTeamMember: vi.fn(),
}));
const sendEmail = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("@/server/repos/staff", () => repos);
vi.mock("@/server/repos/_base", () => ({
  transaction: (_scope: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));
vi.mock("@/server/repos/approvals", () => ({ readAwardCap: () => Promise.resolve({ gold: 500 }) }));
vi.mock("@/server/security/email-key", () => ({ emailKey: (email: string) => email }));
vi.mock("@/server/security/rate-limit", () => ({ limitOrThrow: () => Promise.resolve() }));
vi.mock("@/server/auth/step-up", () => ({ consumeStepUp: () => Promise.resolve(true) }));
vi.mock("@/server/integrations/email", () => ({ sendEmail }));
vi.mock("@/server/emails/StaffInviteEmail", () => ({
  renderStaffInviteEmail: () => Promise.resolve({ subject: "s", html: "h", text: "t" }),
}));
vi.mock("@/server/env", () => ({ env: () => ({ APP_URL: "https://moz.test" }) }));
vi.mock("@/server/log", () => ({ log: () => ({ error: logError }) }));
vi.mock("./audit", () => ({ audit: () => Promise.resolve() }));

const { changeStaffRole, deactivateStaffMember, inviteStaff, resendInvite, STAFF_MESSAGES } =
  await import("./staff");

const owner = mintShopScope({ userId: "u-owner", shopId: "shop-1", role: "owner" });
const member = { id: "st-1", userId: "u-staff", role: "staff", active: true, perAwardLimit: 100 };
const inviteRow = {
  id: "inv-1",
  email: "nia@example.test",
  role: "staff",
  perAwardLimit: 150,
  canRevealPhone: false,
  sendCount: 1,
  expiresAt: new Date(Date.now() + 86_400_000),
  acceptedAt: null,
  revokedAt: null,
};

async function failure(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    return { message: err instanceof Error ? err.message : String(err) };
  }
  throw new Error("expected a failure");
}

const roleChange = () =>
  changeStaffRole(owner, {
    staffId: member.id,
    role: "owner",
    perAwardLimit: null,
    sessionId: "sess-1",
    ip: "local",
  });
const newInvite = () =>
  inviteStaff(owner, {
    email: " Nia@Example.test ",
    role: "staff",
    perAwardLimit: 150,
    canRevealPhone: false,
    sessionId: "sess-1",
    ip: "local",
  });

beforeEach(() => {
  for (const fn of Object.values(repos)) fn.mockReset();
  sendEmail.mockReset();
  logError.mockReset();
  repos.lockTeamMember.mockResolvedValue(member);
  repos.readInviteSender.mockResolvedValue({
    shopName: "Brew & Bloom Café",
    inviterName: "Olivia",
  });
});

describe("[P2-04] staff services: database walls in the owner's words", () => {
  it("the last-owner check, whether the driver puts it on the error or on its cause, becomes the clear message", async () => {
    repos.updateTeamMember.mockRejectedValueOnce({
      code: "23514",
      constraint_name: "shop_staff_last_owner",
    });
    expect(await failure(roleChange)).toEqual({
      code: "VALIDATION",
      message: STAFF_MESSAGES.lastOwner,
    });
    repos.updateTeamMember.mockRejectedValueOnce(
      Object.assign(new Error("wrapped"), {
        cause: { code: "23514", constraint: "shop_staff_last_owner" },
      }),
    );
    expect(await failure(roleChange)).toEqual({
      code: "VALIDATION",
      message: STAFF_MESSAGES.lastOwner,
    });
  });

  it("a serialization failure or deadlock asks the owner to try again; any other error passes through untouched", async () => {
    for (const code of ["40001", "40P01"]) {
      repos.updateTeamMember.mockRejectedValueOnce({ code });
      expect(
        await failure(() =>
          deactivateStaffMember(owner, { staffId: member.id, sessionId: "s", ip: "local" }),
        ),
      ).toEqual({ code: "CONFLICT", message: STAFF_MESSAGES.busy });
    }
    // Another check constraint, a non-string code, and a plain error are not the owner's to read.
    for (const err of [
      { code: "23514", constraint_name: "other_check" },
      { code: 40001, constraint: 7 },
      new Error("connection lost"),
    ]) {
      repos.updateTeamMember.mockRejectedValueOnce(err);
      await expect(roleChange()).rejects.toBe(err);
    }
  });

  it("two invites to one address at the same moment: the unique index's refusal reads as 'already invited'", async () => {
    repos.teamMemberByEmail.mockResolvedValue(null);
    repos.lockOpenInviteFor.mockResolvedValue(null);
    repos.insertInvite.mockRejectedValueOnce({ cause: { code: "23505" } });
    expect(await failure(newInvite)).toEqual({
      code: "VALIDATION",
      message: STAFF_MESSAGES.alreadyInvited,
    });
    const other = new Error("disk full");
    repos.insertInvite.mockRejectedValueOnce(other);
    await expect(newInvite()).rejects.toBe(other);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("a re-send that loses the race to a revoke or an accept is NOT_FOUND, and no email goes out", async () => {
    repos.readInvite.mockResolvedValue(inviteRow);
    repos.rotateInviteToken.mockResolvedValue(null);
    expect(
      (await failure(() => resendInvite(owner, { inviteId: "inv-1", ip: "local" }))).code,
    ).toBe("NOT_FOUND");
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("[P2-04] staff services: a failed invite email", () => {
  it("keeps the invite, reports emailSent false, and logs the error name and HTTP status without the link", async () => {
    repos.teamMemberByEmail.mockResolvedValue(null);
    repos.lockOpenInviteFor.mockResolvedValue(null);
    repos.insertInvite.mockResolvedValue(inviteRow);
    sendEmail.mockRejectedValueOnce(
      Object.assign(new TypeError("provider said no"), { status: 503 }),
    );
    expect(await newInvite()).toEqual({ inviteId: "inv-1", emailSent: false });
    expect(repos.insertInvite.mock.calls[0]?.[1]).toMatchObject({ email: "nia@example.test" });
    expect(logError).toHaveBeenLastCalledWith(
      { shopId: "shop-1", errName: "TypeError", status: 503 },
      "staff invite email not sent",
    );
    // A thrown non-Error with no status: still logged, by kind only.
    sendEmail.mockRejectedValueOnce("timeout");
    expect(await newInvite()).toEqual({ inviteId: "inv-1", emailSent: false });
    expect(logError).toHaveBeenLastCalledWith(
      { shopId: "shop-1", errName: "unknown" },
      "staff invite email not sent",
    );
    expect(JSON.stringify(logError.mock.calls)).not.toContain("token");
  });
});
