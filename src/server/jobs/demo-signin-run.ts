import "server-only";
import { systemScope } from "@/server/authz/scope";
import { recordHeartbeat } from "@/server/repos/jobs";
import { DEMO_SIGNIN_HEARTBEATS } from "./health-monitor";

const SCOPE = systemScope("demo sign-in check: run result");

/** The demo sign-in check's result as the heartbeat health.demo_signin reads: pass or fail and total ms, nothing else. */
export async function recordDemoSignInRun(r: { ok: boolean; ms: number }): Promise<void> {
  await recordHeartbeat(
    SCOPE,
    r.ok ? DEMO_SIGNIN_HEARTBEATS.ok : DEMO_SIGNIN_HEARTBEATS.failed,
    Math.round(r.ms),
  );
}
