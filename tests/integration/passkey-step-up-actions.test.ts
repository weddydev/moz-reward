import { describe, expect, it, vi } from "vitest";
import { auditFilterParams, parseAuditFilters } from "@/lib/audit-log";
import { newId } from "@/lib/id";
import { STEP_UP_PROOF_MESSAGE } from "@/lib/step-up-proof";
import { passkeyRp } from "@/server/auth/passkey-rp";
import { consumeStepUp } from "@/server/auth/step-up";
import type { Principal } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { auditFiltersHash, exportFilters } from "@/server/services/audit-log";
import { makeAdmin, makeShop, makeStaff } from "@/server/testing/factories";
import { createPasswordUser } from "../fixtures/auth";
import {
  registerSoftPasskey,
  type SoftAuthenticator,
  softAuthenticator,
} from "../support/webauthn";

// Outside a request: no headers and a cookie store that holds nothing (as the authz matrix).
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const customers = await import("@/features/admin/customers/actions");
const broadcasts = await import("@/features/admin/broadcasts/actions");
const fraud = await import("@/features/admin/fraud/actions");
const content = await import("@/features/admin/content/actions");
const shops = await import("@/features/admin/shops/actions");
const resets = await import("@/features/admin/shops/reset-two-step-actions");
const links = await import("@/features/admin/password-link/actions");
const team = await import("@/features/admin/team/actions");
const applications = await import("@/features/admin/applications/actions");
const audit = await import("@/features/admin/audit/actions");
const credit = await import("@/features/admin/plans/credit-note-actions");
const staff = await import("@/features/staff/actions");
const system = await import("@/features/admin/system/actions");
const shopCustomers = await import("@/features/customers/actions");

/**
 * P5-07 step D2 (plan row 6, MED-8; C-118): every step-up action takes a passkey as well as a code. The first call
 * (`passkey: "options"`) answers the challenge for that action's own purpose and target; the second (the assertion)
 * stores the same grant a code would. Exactly one proof per call. The verifier itself: passkey-step-up.test.ts.
 */

type Result = { ok: boolean; data?: unknown; error?: { code: string; fieldErrors?: unknown } };

async function principalFor(userId: string): Promise<Principal> {
  return loadPrincipal({
    userId,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
    sessionId: newId(),
    clientIp: "203.0.113.7",
  });
}

async function adminOwner(): Promise<{ p: Principal; auth: SoftAuthenticator }> {
  const user = await createPasswordUser();
  await makeAdmin(user.id, "owner", {}, { passkey: false });
  const auth = softAuthenticator();
  await registerSoftPasskey(user.id, auth);
  return { p: await principalFor(user.id), auth };
}

async function shopOwner(): Promise<{ p: Principal; auth: SoftAuthenticator; shopId: string }> {
  const user = await createPasswordUser();
  const shop = await makeShop();
  await makeStaff(shop.id, user.id, "owner");
  const auth = softAuthenticator();
  await registerSoftPasskey(user.id, auth);
  return { p: await principalFor(user.id), auth, shopId: shop.id };
}

const optionsOf = (r: Result): { challenge: string } | undefined =>
  r.ok && typeof r.data === "object" && r.data !== null && "passkeyOptions" in r.data
    ? (r.data as { passkeyOptions: { challenge: string } }).passkeyOptions
    : undefined;

/** Options from `call`, signed by `auth`, sent back through the same call. */
async function passkeyRound(
  p: Principal,
  auth: SoftAuthenticator,
  call: (proof: object) => Promise<Result>,
  counter: number,
): Promise<Result> {
  return runAsPrincipal(p, async () => {
    const first = await call({ passkey: "options" });
    const options = optionsOf(first);
    if (!options) throw new Error(`expected options, got ${JSON.stringify(first)}`);
    const rp = passkeyRp();
    const assertion = auth.assert({
      challenge: options.challenge,
      origin: rp.origin,
      rpID: rp.rpID,
      counter,
    });
    return call({ passkey: assertion });
  });
}

describe("[P5-07] every step-up action takes a passkey (plan row 6, MED-8)", () => {
  it("each admin step-up action answers a passkey challenge for its own target", async () => {
    const { p } = await adminOwner();
    const calls: Record<string, (proof: object) => Promise<Result>> = {
      recovery: (proof) => customers.stepUpForRecoveryAction({ recoveryId: newId(), ...proof }),
      erase: (proof) => customers.stepUpForEraseAction({ userId: newId(), ...proof }),
      broadcast: (proof) =>
        broadcasts.stepUpForBroadcastAction({
          title: "Bank holiday hours",
          body: "Most shops open later on Monday.",
          when: { kind: "now" },
          showDays: 7,
          ...proof,
        }),
      fraud: (proof) =>
        fraud.stepUpForFraudFlagAction({ flagId: newId(), purpose: "fraud-reverse", ...proof }),
      awardCap: (proof) => content.stepUpForAwardCapAction({ pence: 5_000, gold: 50, ...proof }),
      staffTwoStep: (proof) =>
        resets.stepUpForStaffTwoStepResetAction({ shopId: newId(), userId: newId(), ...proof }),
      passwordLink: (proof) => links.stepUpForPasswordLinkAction({ userId: newId(), ...proof }),
      shopClose: (proof) => shops.stepUpForShopCloseAction({ shopId: newId(), ...proof }),
      team: (proof) =>
        team.stepUpForAdminTeamAction({ for: { action: "remove", userId: newId() }, ...proof }),
      activation: (proof) =>
        applications.stepUpForActivationAction({ applicationId: newId(), ...proof }),
      auditExport: (proof) =>
        audit.stepUpForAuditExportAction({ query: "from=2026-12-01&to=2026-12-14", ...proof }),
      creditNote: (proof) => credit.stepUpForCreditNoteAction({ invoiceId: newId(), ...proof }),
      jobRetry: (proof) => system.stepUpForJobRetryAction({ failedJobId: newId(), ...proof }),
    };
    // The discard step-up checks the job count first (no failed job here: NOT_FOUND), so its schema took the proof.
    const discard = await runAsPrincipal(p, () =>
      system.stepUpForDiscardLikeAction({
        failedJobId: newId(),
        count: 1,
        shownAt: new Date().toISOString(),
        passkey: "options",
      }),
    );
    expect(discard).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    for (const [name, call] of Object.entries(calls)) {
      const res = await runAsPrincipal(p, () => call({ passkey: "options" }));
      expect(typeof optionsOf(res)?.challenge, name).toBe("string");
    }
  });

  it("[P5-14] confirmations are limited to 20 a minute per person and purpose, passkey options included", async () => {
    const [a, b] = [await adminOwner(), await adminOwner()];
    const close = (p: Principal): Promise<Result> =>
      runAsPrincipal(p, () =>
        shops.stepUpForShopCloseAction({ shopId: newId(), passkey: "options" }),
      );
    for (let i = 0; i < 20; i++) expect(optionsOf(await close(a.p)), String(i)).toBeDefined();
    expect(await close(a.p)).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    // Another purpose, and another person, have their own.
    const credited = await runAsPrincipal(a.p, () =>
      credit.stepUpForCreditNoteAction({ invoiceId: newId(), passkey: "options" }),
    );
    expect(optionsOf(credited)).toBeDefined();
    expect(optionsOf(await close(b.p))).toBeDefined();
  });

  it("[P5-14] an admin owner confirms one failed job's retry with a passkey: the grant is that job's", async () => {
    const { p, auth } = await adminOwner();
    const failedJobId = newId();
    const res = await passkeyRound(
      p,
      auth,
      (proof) => system.stepUpForJobRetryAction({ failedJobId, ...proof }),
      1,
    );
    expect(res).toMatchObject({ ok: true, data: { confirmed: true } });
    const used = (retryJobId: string): Promise<boolean> =>
      consumeStepUp({
        sessionId: p.sessionId ?? "",
        userId: p.userId,
        retryJobId,
        purpose: "jobs-retry",
      });
    expect(await used(newId())).toBe(false);
    expect(await used(failedJobId)).toBe(true);
  });

  it("an admin owner confirms the audit export with a passkey alone: the grant is the code's grant", async () => {
    const { p, auth } = await adminOwner();
    const query = "from=2026-12-01&to=2026-12-14";
    const res = await passkeyRound(
      p,
      auth,
      (proof) => audit.stepUpForAuditExportAction({ query, ...proof }),
      1,
    );
    expect(res).toEqual({ ok: true, data: { confirmed: true } });
    const filters = exportFilters(Object.fromEntries(new URLSearchParams(query)), new Date());
    expect(
      await consumeStepUp({
        sessionId: p.sessionId ?? "",
        userId: p.userId,
        filtersHash: auditFiltersHash(filters),
        purpose: "audit-export",
      }),
    ).toBe(true);
  });

  it("[P5-14] the audit export's target is the same either side of UK midnight; without both days it is refused", async () => {
    const { p, auth } = await adminOwner();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-04T23:59:58Z") });
    try {
      // What the page sends when nobody chose a date: its default range, spelled out.
      const query = new URLSearchParams(
        auditFilterParams(parseAuditFilters({}, new Date()).filters),
      ).toString();
      let calls = 0;
      const res = await passkeyRound(
        p,
        auth,
        (proof) => {
          calls += 1;
          if (calls === 2) vi.setSystemTime(new Date("2026-12-05T00:00:02Z"));
          return audit.stepUpForAuditExportAction({ query, ...proof });
        },
        1,
      );
      expect(calls).toBe(2);
      expect(res).toEqual({ ok: true, data: { confirmed: true } });
      for (const open of ["", "from=2026-12-01", "to=2026-12-01"]) {
        const refused = await runAsPrincipal(p, () =>
          audit.stepUpForAuditExportAction({ query: open, passkey: "options" }),
        );
        expect(refused, open).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("[C-118] a shop owner confirms the customer export with a passkey (no code), and the export is queued", async () => {
    const { p, auth, shopId } = await shopOwner();
    const res = await passkeyRound(
      p,
      auth,
      (proof) => shopCustomers.stepUpForExportAction({ shopId, ...proof }),
      1,
    );
    expect(res).toEqual({ ok: true, data: { confirmed: true } });
    const queued = await runAsPrincipal(p, () =>
      shopCustomers.requestCustomerExportAction({ shopId }),
    );
    expect(queued).toMatchObject({ ok: true, data: { status: "queued" } });
  });

  it("a shop owner's team step-up takes a passkey too, for the one purpose it names", async () => {
    const { p, auth, shopId } = await shopOwner();
    const res = await passkeyRound(
      p,
      auth,
      (proof) => staff.stepUpForTeamAction({ shopId, purpose: "staff-reveal", ...proof }),
      1,
    );
    expect(res).toEqual({ ok: true, data: { confirmed: true } });
    const target = { sessionId: p.sessionId ?? "", userId: p.userId, shopId };
    expect(await consumeStepUp({ ...target, purpose: "staff-role" })).toBe(false);
    expect(await consumeStepUp({ ...target, purpose: "staff-reveal" })).toBe(true);
  });

  it("[P5-14] a code from an owner with no authenticator app: the message names no other task (an export)", async () => {
    const { p, shopId } = await shopOwner();
    const security = await import("@/features/auth/passkey-actions");
    const answers: Result[] = await runAsPrincipal(p, async () => [
      await staff.stepUpForTeamAction({ shopId, purpose: "staff-role", code: "123456" }),
      await security.stepUpForPasskeyAddAction({ code: "123456" }),
    ]);
    for (const answer of answers) {
      expect(answer).toMatchObject({
        ok: false,
        error: {
          code: "FORBIDDEN",
          message:
            "This needs an authenticator app on your account. Add one in Security settings, then try again.",
        },
      });
    }
  });

  it("exactly one proof: a code and a passkey together, or neither, is VALIDATION on the code field", async () => {
    const { p } = await adminOwner();
    for (const proof of [{ code: "123456", passkey: "options" }, {}]) {
      const res = await runAsPrincipal(p, () =>
        customers.stepUpForEraseAction({ userId: newId(), ...proof }),
      );
      expect(res).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", fieldErrors: { code: [STEP_UP_PROOF_MESSAGE] } },
      });
    }
  });

  it("an assertion for one action's target never confirms another's (shop close A ≠ shop close B)", async () => {
    const { p, auth } = await adminOwner();
    const [a, b] = [newId(), newId()];
    await runAsPrincipal(p, async () => {
      const first = await shops.stepUpForShopCloseAction({ shopId: a, passkey: "options" });
      const options = optionsOf(first);
      if (!options) throw new Error("expected options");
      const rp = passkeyRp();
      const assertion = auth.assert({
        challenge: options.challenge,
        origin: rp.origin,
        rpID: rp.rpID,
        counter: 1,
      });
      const other = await shops.stepUpForShopCloseAction({ shopId: b, passkey: assertion });
      expect(other).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    });
  });
});
