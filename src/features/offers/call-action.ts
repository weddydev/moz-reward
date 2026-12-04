import { networkErrorMessage } from "@/features/auth/network";

/** An action's answer as the client sees it (the server's `Result`, kept here so no server module is imported). */
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };

/**
 * Runs a server action; a request that never completes (offline, server down) becomes a refusal with the usual
 * words, so a form never hangs.
 */
export async function callAction<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch {
    return { ok: false, error: { code: "INTERNAL", message: networkErrorMessage() } };
  }
}
