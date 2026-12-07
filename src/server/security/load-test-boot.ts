import "server-only";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { captureOpsWarning } from "@/server/observability/sentry";
import { LOAD_TEST_SCOPES, type LoadTestEnv, loadTestActive } from "./load-test-ip";

type Deps = {
  warn: (fields: Record<string, unknown>, msg: string) => void;
  sentry: (message: string, context: Record<string, unknown>) => void;
};

/**
 * Web boot (P2-16 step N, F1): a staging process started with LOAD_TEST_IP says so once, in the log and in Sentry,
 * with the end time and scopes, never the address. An UNTIL already past is ignored (a restart after expiry must
 * not crash-loop staging; design check 7 Dec) and said as well. Returns what it announced.
 */
export function announceLoadTestExemption(
  e: LoadTestEnv = env(),
  now = Date.now(),
  deps: Deps = {
    warn: (fields, msg) => {
      log().warn(fields, msg);
    },
    sentry: captureOpsWarning,
  },
): "active" | "expired" | null {
  if (e.LOAD_TEST_IP === undefined || e.LOAD_TEST_UNTIL === undefined) return null;
  const until = new Date(e.LOAD_TEST_UNTIL).toISOString();
  const context = { until, scopes: [...LOAD_TEST_SCOPES] };
  if (loadTestActive(e, now)) {
    deps.warn({ event: "load_test.exemption", ...context }, "load-test IP exemption active");
    deps.sentry("Load-test IP exemption active", context);
    return "active";
  }
  deps.warn(
    { event: "load_test.exemption_expired", ...context },
    "load-test IP exemption expired: ignored (remove it: moz-deploy load-test-ip staging off)",
  );
  deps.sentry("Load-test IP exemption expired, ignored", context);
  return "expired";
}
