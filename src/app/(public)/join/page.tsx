import { ChartColumn, Crown, Megaphone, Store } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { JoinForm } from "@/features/registration/JoinForm";
import { JoinPhoneMock } from "@/features/registration/JoinPhoneMock";
import { SHOP_TERMS_VERSION } from "@/lib/consent-versions";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { closeToVisitors } from "@/server/portal/closed";
import { readPublicPlanPrices } from "@/server/services/plan-prices";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Apply to join",
  description:
    "Bring your regulars back with Moz Rewards: Gold Vault loyalty, offers and simple customer insights for local shops.",
};

const BENEFITS = [
  {
    icon: Crown,
    id: "loyalty",
    title: "Gold Vault loyalty",
    body: "Turn everyday visits into lasting rewards and repeat business.",
  },
  {
    icon: Megaphone,
    id: "offers",
    title: (
      <>
        Offers and <span className="inline-block max-w-full hyphens-auto">announcements</span>
      </>
    ),
    body: "Share special offers, new arrivals and updates with your customers.",
  },
  {
    icon: ChartColumn,
    id: "insights",
    title: "Customer insights",
    body: "See visits, rewards and engagement in one simple dashboard.",
  },
] as const;

/**
 * Public shop registration (P2-08, PRODUCT §15, DESIGN §15 screen 14): hero and benefits, then the application
 * card. Mobile stacks them; from 1024 px the benefits and a phone mock sit left of the form card. No account is
 * needed to apply.
 */
export default async function JoinPage(): Promise<React.JSX.Element> {
  await closeToVisitors("/join"); // W3: no applications from strangers while production is private
  // DI-01: the countries this request may use (the UK and what SHOP_COUNTRIES names). Reading the request makes the
  // page render per request, never prerendered with the build's env (security design check M1).
  const countries = await shopCountriesForRequest();
  const prices = countries.length > 1 ? await readPublicPlanPrices() : NO_PLAN_PRICES; // IC-5
  return (
    <div className="flex w-full flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-[1280px] items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link href="/" className="hit-44 font-display text-h3 flex items-center gap-2">
          <Icon icon={Crown} size={24} className="text-gold-deep" />
          Moz Rewards
        </Link>
        <Link
          href="/staff/sign-in"
          className="hit-44 text-small font-semibold underline underline-offset-4"
          data-testid="join-shop-login"
        >
          Shop sign in
        </Link>
      </header>

      <main
        id="main"
        className="mx-auto grid w-full max-w-[1280px] flex-1 grid-cols-1 gap-8 px-4 pt-4 pb-16 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12 lg:pt-10"
      >
        {/* At 200% text on 320 px a long word breaks instead of widening the page: with a hyphen where the browser has
            the dictionary (`hyphens-auto`), anywhere otherwise. */}
        <section
          aria-labelledby="join-hero"
          className="flex flex-col gap-6 wrap-anywhere lg:sticky lg:top-10 lg:self-start lg:pt-6"
        >
          <p className="bg-ivory text-small text-gold-deep flex w-fit items-center gap-2 rounded-full px-3 py-1.5 font-bold">
            <Icon icon={Store} size={16} />
            For local shops
          </p>
          <h1 id="join-hero" className="text-display text-balance">
            Bring your regulars back,{" "}
            <span className="decoration-gold inline-block max-w-full hyphens-auto underline decoration-[3px] underline-offset-[0.18em]">
              beautifully.
            </span>
          </h1>
          <p className="text-body text-ink-2 max-w-[46ch]">
            A simple loyalty and engagement platform that helps local shops build stronger customer
            relationships.
          </p>
          <ul className="flex flex-col gap-4" data-testid="join-benefits">
            {BENEFITS.map((b) => (
              <li key={b.id} className="flex items-start gap-4">
                <span
                  aria-hidden="true"
                  className="bg-ivory text-gold-deep grid size-12 shrink-0 place-items-center rounded-2xl"
                >
                  <Icon icon={b.icon} size={24} />
                </span>
                <span className="flex flex-col gap-1">
                  <span className="text-h3">{b.title}</span>
                  <span className="text-small text-ink-2">{b.body}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4 hidden lg:block">
            <JoinPhoneMock />
          </div>
        </section>

        <Card gilded className="rounded-[var(--r-lg)] p-5 sm:p-8" data-testid="join-card">
          {/* The form brings its own heading and intro, so the answer replaces them (DR-M4). */}
          <JoinForm termsVersion={SHOP_TERMS_VERSION} countries={countries} prices={prices} />
        </Card>
      </main>
    </div>
  );
}
