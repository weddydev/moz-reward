/**
 * Whether the game page exposes its test hook (`window.__mozGame`): the local and test environments only, never
 * staging or production (P4-B close security review S1).
 */
export function gameTestHookOn(appEnv: "local" | "test" | "staging" | "production"): boolean {
  return appEnv === "local" || appEnv === "test";
}
