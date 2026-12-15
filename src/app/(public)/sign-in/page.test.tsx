import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const req = vi.hoisted(() => ({ userAgent: "" }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ "user-agent": req.userAgent })),
}));
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("@/server/repos/shops", () => ({ findActiveShopName: () => Promise.resolve(null) }));
vi.mock("@/server/env", () => ({
  env: () => ({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }),
}));

import { CustomerSignInForm } from "@/features/auth/CustomerSignInForm";
import SignInPage from "./page";

type Props = { googleEnabled?: boolean; children?: ReactNode };

/** What the page hands the sign-in form, running its async server components on the way. */
async function googleEnabled(node: ReactNode): Promise<boolean | undefined> {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = await googleEnabled(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const { type, props } = node as ReactElement<Props>;
  if (type === CustomerSignInForm) return props.googleEnabled;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction")
    return googleEnabled(await (type as (p: Props) => Promise<ReactNode>)(props));
  return googleEnabled(props.children);
}

const CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const WEBVIEW = CHROME.replace("Pixel 8)", "Pixel 8 Build/AP3A; wv)");

describe("[P5-02] the Google button with Google sign-in switched on", () => {
  it.each([
    ["Chrome, Custom Tabs and the installed app: shown", CHROME, true],
    ["an Android WebView, where Google refuses sign-in: hidden", WEBVIEW, false],
  ])("[P5-02] %s", async (_where, userAgent, want) => {
    req.userAgent = userAgent;
    expect(await googleEnabled(SignInPage({ searchParams: Promise.resolve({}) }))).toBe(want);
  });
});
