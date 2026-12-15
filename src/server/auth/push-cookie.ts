import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "@/server/env";

/**
 * "Push was turned on in this browser, in this session" (P5-02, plan §5 H1; PRODUCT §18 "iOS storage eviction"). The
 * worker deletes a subscription's row once the push service says it is gone, so the row can't remember the choice. The
 * value is a one-way tag of the session id: another session, or another person on the same phone, never matches it, and
 * it opens nothing by itself. Written when a press or a re-bind succeeds, removed when push is turned off here.
 */
export const PUSH_COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;

export function pushCookie(appUrl: string = env().APP_URL): {
  name: string;
  options: { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number };
} {
  const https = new URL(appUrl).protocol === "https:";
  return {
    name: https ? "__Host-moz-push" : "moz-push",
    options: {
      httpOnly: true,
      secure: https,
      sameSite: "lax",
      path: "/",
      maxAge: PUSH_COOKIE_MAX_AGE_SEC,
    },
  };
}

export const pushSessionTag = (sessionId: string): string =>
  createHash("sha256").update(`moz:push-session:v1:${sessionId}`).digest("base64url");

/** Whether push was turned on here in this very session. */
export async function pushRemembered(sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  return (await cookies()).get(pushCookie().name)?.value === pushSessionTag(sessionId);
}

/** Written only when it changes: a cookie set by a server action makes Next render the whole page again. */
export async function rememberPush(sessionId: string): Promise<void> {
  if (await pushRemembered(sessionId)) return;
  const c = pushCookie();
  (await cookies()).set(c.name, pushSessionTag(sessionId), c.options);
}

export async function forgetPush(): Promise<void> {
  const c = pushCookie();
  const jar = await cookies();
  if (jar.get(c.name) === undefined) return;
  jar.set(c.name, "", { ...c.options, maxAge: 0 });
}
