import { vi } from "vitest";
import { requestMyDataExportAction, updateMyProfileAction } from "@/features/me/actions";
import { authzMatrix, type Role } from "./harness";

// Outside a request: no headers (demo mode is then the env switch alone) and an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P5-01 step C (plan §3, §4): Me's own-account actions. Every signed-in account acts on its own data only (the user
 * id comes from the session, never the input); signed out is refused. Real rows (one open export, the 3-in-30-days
 * limit, the phone's fresh sign-in, the security mail) are proven in tests/integration/dsar-export.test.ts and
 * tests/integration/profile-edit.test.ts.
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

authzMatrix("requestMyDataExportAction", {
  allow: SIGNED_IN,
  run: () => requestMyDataExportAction({}),
});

authzMatrix("updateMyProfileAction", {
  allow: SIGNED_IN,
  // Accounts without a customer profile get NOT_FOUND; a different phone from an older sign-in, REAUTH_REQUIRED.
  allowCodes: ["NOT_FOUND", "REAUTH_REQUIRED"],
  run: () =>
    updateMyProfileAction({
      fullName: "Matrix Person",
      phone: "07400 123456",
      birthdayDay: null,
      birthdayMonth: null,
    }),
});
