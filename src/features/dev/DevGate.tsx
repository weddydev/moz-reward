import { notFound } from "next/navigation";
import { connection } from "next/server";
import { env } from "@/server/env";

/**
 * /dev/* galleries (/dev/ui, /dev/motion, …): available locally and in tests only; 404 in production (SECURITY §5)
 * and on staging, which is public for the client's demo (DR-02, TEMPORARY T-23; `/dev/guard-check` would let anyone
 * fire errors into Sentry), and in any unknown environment. Read per request, so one build serves every environment.
 */
export async function DevGate({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  await connection();
  const appEnv = env().APP_ENV;
  if (appEnv !== "local" && appEnv !== "test") notFound();
  return <>{children}</>;
}
