import { beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { currentPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { ipKey, limiterKey, limiterRedis, UNKNOWN_IP } from "@/server/security/rate-limit";
import { listFraudFlags, readFraudFlagDetail } from "@/server/services/fraud-monitor";
import { adminServiceResult, authzMatrix, ROLES, VIEWING_AS, world } from "./harness";
import { currentTotp, giveAuthenticators } from "../support/authenticator";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  confirmFraudFlagAction,
  contactFraudFlagShopAction,
  dismissFraudFlagAction,
  retryFraudFlagAction,
  reverseFraudFlagAction,
  stepUpForFraudFlagAction,
  suspendFraudFlagCustomerAction,
  suspendFraudFlagStaffAction,
  voidFraudFlagGameAction,
} = await import("@/features/admin/fraud/actions");

/**
 * P4-08 (plan §4; design check M7): the fraud monitor. The admin owner, support and moderator read flags and dismiss or
 * confirm them; the admin owner and support act (reverse, suspend, contact, void, retry); finance, every shop scope
 * (staff or owner of any shop), customers, anonymous callers and an admin without MFA are refused. A random flag id
 * takes an allowed admin to NOT_FOUND. What the actions do: tests/integration/fraud-monitor.test.ts.
 */
const READERS = ["admin_owner", "admin_support", "admin_moderator"] as const;
const ACTORS = ["admin_owner", "admin_support"] as const;
const NOTE = "Checked with the shop: a genuine award.";

let secrets = new Map<string, string>();

beforeAll(async () => {
  const w = await world();
  const stepping = ROLES.filter((r) => {
    const as = VIEWING_AS[r] ?? r;
    return as === "admin_owner" || as === "admin_support";
  });
  secrets = await giveAuthenticators(
    stepping.map((r) => {
      const id = w.principals[r]?.userId;
      if (!id) throw new Error(`no ${r} in the matrix world`);
      return id;
    }),
  );
});

/** The matrix principals carry no auth session id; a step-up grant is bound to one, so give them one. */
async function withSession<T>(fn: () => Promise<T>): Promise<T> {
  const p = await currentPrincipal();
  return runAsPrincipal(p ? { ...p, sessionId: newId() } : null, fn);
}

async function myCode(): Promise<string> {
  await limiterRedis().del(limiterKey(ipKey("staff-2fa", UNKNOWN_IP)));
  const userId = (await currentPrincipal())?.userId ?? "";
  return currentTotp(secrets.get(userId));
}

authzMatrix("service listFraudFlags (/admin/fraud)", {
  allow: READERS,
  run: () => adminServiceResult((scope) => listFraudFlags(scope, { status: "open" })),
});

authzMatrix("service readFraudFlagDetail (/admin/fraud/[flagId])", {
  allow: READERS,
  allowCodes: ["NOT_FOUND"],
  run: () => adminServiceResult((scope) => readFraudFlagDetail(scope, newId())),
});

authzMatrix("dismissFraudFlagAction", {
  allow: READERS,
  allowCodes: ["NOT_FOUND"],
  run: () => dismissFraudFlagAction({ flagId: newId(), note: NOTE }),
});

authzMatrix("confirmFraudFlagAction", {
  allow: READERS,
  allowCodes: ["NOT_FOUND"],
  run: () => confirmFraudFlagAction({ flagId: newId(), note: "" }),
});

authzMatrix("stepUpForFraudFlagAction", {
  // The admin's right code succeeds; a re-run inside the same 30 s step is a replay (VALIDATION), still allowed.
  allow: ACTORS,
  allowCodes: ["VALIDATION"],
  run: async () => {
    const code = await myCode();
    return withSession(() =>
      stepUpForFraudFlagAction({ flagId: newId(), purpose: "fraud-reverse", code }),
    );
  },
});

authzMatrix("reverseFraudFlagAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => reverseFraudFlagAction({ flagId: newId(), reason: "mistake" })),
});

authzMatrix("suspendFraudFlagCustomerAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () =>
    suspendFraudFlagCustomerAction({ flagId: newId(), reason: "Repeated fraud confirmed." }),
});

authzMatrix("suspendFraudFlagStaffAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => suspendFraudFlagStaffAction({ flagId: newId(), note: "" })),
});

authzMatrix("contactFraudFlagShopAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => contactFraudFlagShopAction({ flagId: newId(), message: "Please check receipts." }),
});

authzMatrix("voidFraudFlagGameAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => voidFraudFlagGameAction({ flagId: newId(), note: "" }),
});

authzMatrix("retryFraudFlagAction", {
  allow: ACTORS,
  allowCodes: ["NOT_FOUND"],
  run: () => withSession(() => retryFraudFlagAction({ flagId: newId() })),
});

describe("[P4-08] authz: fraud actions take the flag id and a note or reason only (IDOR, M7)", () => {
  const flagId = newId();
  const tampered = { receiptId: newId(), userId: newId(), shopId: newId(), sessionId: newId() };
  const cases: Array<[string, () => Promise<{ ok: boolean; error?: { code: string } }>]> = [
    ["dismiss", () => dismissFraudFlagAction({ flagId, note: NOTE, ...tampered })],
    ["confirm", () => confirmFraudFlagAction({ flagId, note: "", userId: newId() })],
    ["reverse", () => reverseFraudFlagAction({ flagId, reason: "mistake", receiptId: newId() })],
    [
      "suspend customer",
      () => suspendFraudFlagCustomerAction({ flagId, reason: "Repeated fraud.", userId: newId() }),
    ],
    ["suspend staff", () => suspendFraudFlagStaffAction({ flagId, note: "", shopId: newId() })],
    ["contact", () => contactFraudFlagShopAction({ flagId, message: "Hi.", shopId: newId() })],
    ["void", () => voidFraudFlagGameAction({ flagId, note: "", sessionId: newId() })],
    ["retry", () => retryFraudFlagAction({ flagId, receiptId: newId() })],
  ];
  for (const [name, run] of cases) {
    it(`${name}: an extra target id is refused (VALIDATION) before anything is read`, async () => {
      const w = await world();
      const result = await runAsPrincipal(w.principals.admin_owner, () => withSession(run));
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("VALIDATION");
    });
  }
});
