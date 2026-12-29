import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const req = vi.hoisted(() => ({ userAgent: "", shopLookups: 0 }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ "user-agent": req.userAgent })),
}));
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("@/server/repos/shops", () => ({
  findActiveShopName: () => {
    req.shopLookups += 1;
    return Promise.resolve("Brew & Bloom");
  },
}));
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

/** The page's words, running its async server components on the way (the form itself is not rendered). */
async function words(node: ReactNode): Promise<string> {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return (await Promise.all((node as ReactNode[]).map(words))).join("");
  if (!isValidElement(node)) return "";
  const { type, props } = node as ReactElement<Props>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction")
    return words(await (type as (p: Props) => Promise<ReactNode>)(props));
  return words(props.children);
}

describe("[P5-14] W3: the sign-in page's line above the form", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    req.shopLookups = 0;
  });
  const fromShop = () =>
    words(SignInPage({ searchParams: Promise.resolve({ returnTo: "/s/BREW42" }) }));

  it("[P5-14] W3: private: says it is by invitation, and never looks the shop up", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    const text = await fromShop();
    expect(text).toContain("Moz Rewards is open by invitation for now");
    expect(text).not.toContain("Brew & Bloom");
    expect(req.shopLookups).toBe(0);
  });
  it("[P5-14] W3: open: the shop's name, as before", async () => {
    const text = await fromShop();
    expect(text).toContain("Sign in to collect gold at Brew & Bloom.");
    expect(text).not.toContain("invitation");
  });
});
