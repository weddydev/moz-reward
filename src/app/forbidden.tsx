import { Lock } from "lucide-react";
import { StandaloneStatePage } from "@/features/portal/StateBody";
import { forbiddenHome } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "No access" };

/** A portal that lets this user in (`forbiddenHome`); the public home page if that can't be worked out. */
async function homePath(): Promise<string> {
  try {
    return await forbiddenHome();
  } catch {
    return "/";
  }
}

/**
 * The 403 page (P0-12): what `forbidden()` renders, with no portal shell or nav. It never says which role
 * the page needs or whether the page exists for someone else; the one way on is the user's own portal.
 */
export default async function Forbidden(): Promise<React.JSX.Element> {
  return (
    <StandaloneStatePage
      as="main"
      page="forbidden"
      icon={Lock}
      title="You don't have access to this page"
      message="If you think you should, ask the person who manages your account."
      action={{ href: await homePath(), label: "Go to my home page" }}
    />
  );
}
