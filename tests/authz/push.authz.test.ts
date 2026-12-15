import { createECDH, randomBytes } from "node:crypto";
import { vi } from "vitest";
import {
  pushRestorable,
  restorePush,
  subscribePush,
  unsubscribePush,
} from "@/features/notifications/push-actions";
import { authzMatrix, type Role } from "./harness";
import type * as NextHeaders from "next/headers";

// The push cookie (P5-02): outside a request there is none.
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof NextHeaders>()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P3-07 (security design MUSTs 6–8): any signed-in user may subscribe or unsubscribe their own browser (customers, and
 * shop teams for their own transactional pushes); anonymous callers are denied. The user and session come from the
 * request. The matrix's principals carry no session id, so a subscribe there answers NOT_FOUND ("sign in again") after
 * the policy let it through; the walls themselves are in tests/integration/push-subscriptions.test.ts.
 */
const SIGNED_IN: Role[] = [
  "customer",
  "staff_other_shop",
  "owner_other_shop",
  "staff_own_shop",
  "owner_own_shop",
  "owner_own_shop_no_mfa",
  "staff_own_shop_inactive",
  "admin_owner",
  "admin_support",
  "admin_moderator",
  "admin_finance",
  "admin_owner_no_mfa",
];

const subscription = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
};

authzMatrix("subscribePush", {
  allow: SIGNED_IN,
  allowCodes: ["NOT_FOUND"],
  run: () => subscribePush(subscription()),
});

authzMatrix("unsubscribePush", {
  allow: SIGNED_IN,
  run: () => unsubscribePush({ endpoint: subscription().endpoint }),
});

authzMatrix("pushRestorable", {
  allow: SIGNED_IN,
  run: () => pushRestorable({}),
});

// Without this session's cookie everyone is refused after the policy; the walls are in the integration test.
authzMatrix("restorePush", {
  allow: [],
  run: () => restorePush(subscription()),
});
