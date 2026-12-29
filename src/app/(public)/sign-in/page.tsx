import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { AuthCard, noticeClass } from "@/features/auth/AuthCard";
import { CustomerSignInForm } from "@/features/auth/CustomerSignInForm";
import { SignInAside } from "@/features/auth/SignInAside";
import { safeReturnTo } from "@/lib/return-to";
import { shopCodeFromReturnTo } from "@/lib/shop-return";
import { isAndroidWebView } from "@/lib/webview";
import { env } from "@/server/env";
import { findActiveShopName } from "@/server/repos/shops";
import { siteIsPrivate } from "@/server/security/site-access";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Sign in" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Coming from a shop's page: say which shop the customer is joining (DESIGN §15 screen 2). */
async function ShopContext({ searchParams }: { searchParams: SearchParams }) {
  const raw = (await searchParams).returnTo;
  // W3: while production is private no shop is named to a visitor, and an unlisted person learns why no mail comes.
  if (siteIsPrivate()) {
    return (
      <p className={noticeClass} data-testid="invitation-only">
        Moz Rewards is open by invitation for now. We only send sign-in links to invited email
        addresses.
      </p>
    );
  }
  const code = shopCodeFromReturnTo(safeReturnTo(typeof raw === "string" ? raw : null));
  const shopName = code ? await findActiveShopName(code) : null;
  if (!shopName) return null;
  return (
    <p className={noticeClass} data-testid="shop-context">
      Sign in to collect gold at <span className="font-semibold">{shopName}</span>.
    </p>
  );
}

async function SignInForm() {
  await connection(); // provider availability is runtime config, not build-time
  const e = env();
  // Google refuses sign-in inside an app's WebView (P5-02, PRODUCT §18): the email link alone is offered there.
  const webView = isAndroidWebView((await headers()).get("user-agent"));
  return (
    <CustomerSignInForm
      googleEnabled={!webView && Boolean(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET)}
    />
  );
}

export default function SignInPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): React.JSX.Element {
  return (
    <AuthCard
      title="Sign in"
      subtitle="Collect gold with every visit. No password needed."
      aside={<SignInAside />}
    >
      <Suspense fallback={null}>
        <ShopContext searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<div className="skeleton h-28 rounded-2xl" />}>
        <SignInForm />
      </Suspense>
    </AuthCard>
  );
}
