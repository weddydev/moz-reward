import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { FxCanvas } from "@/components/motion/FxCanvas";
import { GooFilter } from "@/components/motion/GooFilter";
import { LivingBackground } from "@/components/motion/LivingBackground";
import { CookieNotice } from "@/features/consent/CookieNotice";
import { DemoNoticeLoader } from "@/features/demo/DemoNoticeLoader";
import { CardOwnerGuard } from "@/features/member-card/card-owner";
import { ApplyPreferences } from "@/features/preferences/ApplyPreferences";
import { loadAccountPreferences } from "@/features/preferences/load";
import { parseConsent } from "@/lib/consent";
import { clientEnv } from "@/lib/env";
import { HEAD_SCRIPT } from "@/lib/head-script";
import { demoModeForRequest } from "@/server/demo-mode";
import { fraunces, manrope } from "@/styles/fonts";
import { colourTokens } from "@/styles/tokens";
import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Moz Rewards", template: "%s · Moz Rewards" },
  description: "Collect gold with every visit.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: colourTokens.pearl,
};

/** Streams in after the shell: the profile lookup never delays first paint. */
async function AccountPreferences(): Promise<React.JSX.Element> {
  return <ApplyPreferences account={await loadAccountPreferences()} />;
}

export default async function RootLayout({
  children,
}: LayoutProps<"/">): Promise<React.JSX.Element> {
  // Render per request so Next can put this request's CSP nonce (set by src/proxy.ts) on every script.
  await connection();
  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;
  // DI-04: decided here, not streamed, so the demo row never shifts the page in after first paint.
  const demo = await demoModeForRequest();
  return (
    // suppressHydrationWarning: the pre-paint script sets data-js, data-reduce-motion and the rm / lite classes on
    // <html> before React hydrates.
    <html
      lang="en-GB"
      className={`${fraunces.variable} ${manrope.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Stored motion choice onto <html> before first paint (P0-08 AC 7). Our own constant; nonce from proxy.ts. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          // eslint-disable-next-line react/no-danger -- a constant from our own module, no request data
          dangerouslySetInnerHTML={{ __html: HEAD_SCRIPT }}
        />
      </head>
      <body className="flex min-h-full flex-col">
        <a
          href="#main"
          className="bg-surface shadow-lift sr-only rounded-md px-4 py-2 font-semibold focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
        >
          Skip to content
        </a>
        {/* The Molten ground behind every page: drifting glows and grain (DESIGN §6.1; PD-11). */}
        <LivingBackground />
        <Suspense fallback={null}>
          <AccountPreferences />
        </Suspense>
        {/* Drops a cached member card that isn't this account's (P1-14); ties push to the signed-in session (P5-14). */}
        <Suspense fallback={null}>
          <CardOwnerGuard />
        </Suspense>
        {/* The international demo's badge and notice, only while DEMO_MODE is on (DI-04): a row above the page. */}
        {demo ? <DemoNoticeLoader /> : null}
        {children}
        {/* The shared particle canvas, outside every route transition (DESIGN §7; PD-03). */}
        <FxCanvas />
        {/* The liquid indicators' goo filter, defined once (PD-05). */}
        <GooFilter />
        {clientEnv.NEXT_PUBLIC_UMAMI_PATH && clientEnv.NEXT_PUBLIC_UMAMI_WEBSITE_ID ? (
          <CookieNotice
            path={clientEnv.NEXT_PUBLIC_UMAMI_PATH}
            websiteId={clientEnv.NEXT_PUBLIC_UMAMI_WEBSITE_ID}
            initialChoice={parseConsent(requestHeaders.get("cookie") ?? "")}
          />
        ) : null}
      </body>
    </html>
  );
}
