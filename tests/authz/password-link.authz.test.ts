import { inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { PASSWORD_LINK_MESSAGES, passwordLinkLimitKey } from "@/server/services/password-link";
import { authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { makeAdmin, makeBreakGlass, makeStaff, makeUser } from "../fixtures/factories";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { sendPasswordLinkAction, stepUpForPasswordLinkAction } =
  await import("@/features/admin/password-link/actions");

/**
 * P5-14 (docs/plans/fu-A-pwreset.md rule 1): only the admin owner sends a password link, behind a step-up for that
 * person. Someone on no team takes an allowed admin to the lookup (NOT_FOUND). Then, as the admin owner: themself, the
 * break-glass account, a removed admin, another shop's person, no step-up and another person's. What a link does, and
 * that a refusal changes nothing: tests/integration/password-link.test.ts.
 */
const OWNER = ["admin_owner"] as const;
let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  const stepping = ROLES.filter((r) => (VIEWING_AS[r] ?? r) === "admin_owner");
  secrets = await giveAuthenticators(
    stepping.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
});

/** The matrix principals carry no auth session id; a step-up grant is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>, sessionId = newId()): Promise<T> {
  const p = await currentPrincipal();
  if (p) await limiterRedis().del(limiterKey(passwordLinkLimitKey(p.userId)));
  return runAsPrincipal(p ? { ...p, sessionId } : null, fn);
}

authzMatrix("stepUpForPasswordLinkAction", {
  allow: OWNER,
  allowCodes: ["VALIDATION"], // a re-run inside the same 30 s step is a replay
  run: async () => {
    await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
    const userId = (await currentPrincipal())?.userId ?? "";
    const code = currentTotp(secrets.get(userId));
    return withSession(() => stepUpForPasswordLinkAction({ userId: newId(), code }));
  },
});

authzMatrix("sendPasswordLinkAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: async (w) => {
    const { id: userId } = await makeUser();
    return withSession(() =>
      sendPasswordLinkAction({ userId, shopId: w.shopA.id, checkedBy: "met_in_person" }),
    );
  },
});

describe("[P5-14] sendPasswordLinkAction: the admin owner, and whom", () => {
  it("not themself, the break-glass account, a removed admin or another shop's person; not without this person's step-up", async () => {
    const w = await world();
    const me = w.principals.admin_owner;
    if (!me) throw new Error("no admin_owner in the matrix world");
    const sealed = await makeUser();
    await makeBreakGlass(sealed.id);
    const removed = await makeUser();
    await makeAdmin(removed.id, "support", { active: false });
    const [here, there] = [await makeUser(), await makeUser()];
    await makeStaff(w.shopA.id, here.id, "staff");
    await makeStaff(w.shopB.id, there.id, "staff");
    await giveAuthenticators([here.id, there.id]);
    await db()
      .update(users)
      .set({ twoFactorEnabled: true })
      .where(inArray(users.id, [here.id, there.id]));

    const sessionId = newId();
    const send = (userId: string, shopId: string | null) =>
      runAsPrincipal(me, () =>
        withSession(
          () => sendPasswordLinkAction({ userId, shopId, checkedBy: "met_in_person" }),
          sessionId,
        ),
      );
    const grant = (userId: string) =>
      storeStepUpGrant({
        sessionId,
        userId: me.userId,
        passwordLinkFor: userId,
        purpose: "admin-password-reset",
      });
    for (const [userId, shopId, code, message] of [
      [me.userId, null, "VALIDATION", PASSWORD_LINK_MESSAGES.self],
      [sealed.id, null, "VALIDATION", PASSWORD_LINK_MESSAGES.break_glass],
      [removed.id, null, "VALIDATION", PASSWORD_LINK_MESSAGES.removed_admin],
      [there.id, w.shopA.id, "NOT_FOUND", PASSWORD_LINK_MESSAGES.not_member],
    ] as const) {
      await grant(userId);
      expect(await send(userId, shopId)).toMatchObject({ ok: false, error: { code, message } });
    }
    // Another person's step-up (there.id's, unspent above) is not this one's.
    expect(await send(here.id, w.shopA.id)).toMatchObject({
      ok: false,
      error: { code: "MFA_REQUIRED" },
    });
    await grant(here.id);
    expect(await send(here.id, w.shopA.id)).toEqual({ ok: true, data: { queued: true } });
  });
});
