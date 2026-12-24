import {
  scheduleSignInSignal,
  setDeviceTestContext,
  settleDeviceSignals,
} from "@/server/auth/device-signal";

/**
 * A full sign-in on `headers` (the auth hook's capture, behind Caddy as on staging), settled. A capture gives up after
 * 200 ms by design (P4-08 S5), and on a loaded machine a test's set-up hit that bound and left no signal (KI-291): one
 * that timed out is taken again. The device context stays set; the test's own clean-up takes it away.
 */
export async function signInOnDevice(userId: string, headers: Headers): Promise<void> {
  setDeviceTestContext({ trusted: "caddy" });
  for (let tries = 1; ; tries++) {
    // A team member has passed the second factor (a customer has none).
    scheduleSignInSignal(userId, headers, { mfaVerified: true });
    const outcomes = await settleDeviceSignals();
    if (!outcomes.includes("timeout")) return;
    if (tries === 5) throw new Error("the sign-in's device signal timed out five times");
  }
}
