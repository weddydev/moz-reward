import {
  BellRing,
  CheckCheck,
  Coins,
  Crown,
  Gift,
  type LucideIcon,
  ScanLine,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { InstallAction } from "./InstallAction";
import "./install-page.css";

export type InstallAudience = "customers" | "shops";

type Copy = {
  eyebrow: string;
  title: string;
  lede: string;
  chips: readonly { icon: LucideIcon; label: string }[];
  appName: string;
  open: { href: string; label: string };
  other: { href: string; label: string };
};

/** The two pages' words (UK English; country-neutral, so they serve every country of the demo and production). */
export const INSTALL_COPY: Readonly<Record<InstallAudience, Copy>> = {
  customers: {
    eyebrow: "The Moz Rewards app",
    title: "Your gold, one tap away",
    lede: "Install Moz Rewards on your phone: your gold at every shop, your rewards and offers, straight from your home screen.",
    chips: [
      { icon: Coins, label: "Gold at every shop" },
      { icon: Gift, label: "Rewards to claim" },
      { icon: WifiOff, label: "Works offline" },
    ],
    appName: "Moz Rewards",
    open: { href: "/wallet", label: "Open Moz Rewards" },
    other: { href: "/install/shops", label: "Own a shop? Get Moz Rewards for Shops" },
  },
  shops: {
    eyebrow: "Moz Rewards for Shops",
    title: "Your shop's rewards, in your pocket",
    lede: "Install the shop app: approve visits in a tap, hear about new requests straight away and scan member cards at the till.",
    chips: [
      { icon: CheckCheck, label: "Approve in a tap" },
      { icon: BellRing, label: "Live alerts" },
      { icon: ScanLine, label: "Scan member QR" },
    ],
    appName: "Moz Shops",
    open: { href: "/dashboard", label: "Open your dashboard" },
    other: { href: "/install", label: "Collecting, not selling? Get the customer app" },
  },
};

/** The still screen inside the phone: a member card (customers) or today's dashboard (shops). Decorative. */
function Screen({ audience }: { audience: InstallAudience }): React.JSX.Element {
  if (audience === "customers")
    return (
      <div className="install-screen flex flex-col gap-4 p-4">
        <p className="text-small text-ink-2 font-semibold">Wallet</p>
        <div className="install-member flex aspect-[1.6] flex-col justify-between p-4">
          <span className="text-caption font-bold tracking-[0.16em] uppercase">Gold member</span>
          <span className="text-h2">1,240 gold</span>
          <span className="text-caption font-semibold">Brew &amp; Co · 3 shops</span>
        </div>
        {["Brew & Co", "Kebab House", "Bloom Florist"].map((shop, i) => (
          <div key={shop} className="bg-surface flex items-center justify-between rounded-md p-3">
            <span className="text-small font-semibold">{shop}</span>
            <span className="text-caption text-ink-2">{String(8 - i * 2)} / 10</span>
          </div>
        ))}
      </div>
    );
  return (
    <div className="install-screen flex flex-col gap-3 p-4">
      <p className="text-small text-ink-2 font-semibold">Today</p>
      <div className="bg-surface flex flex-col gap-1 rounded-md p-4">
        <span className="text-caption text-ink-2">Visits</span>
        <span className="text-h2">23</span>
      </div>
      <p className="text-small text-ink-2 font-semibold">Requests</p>
      {["Aisha K.", "Omar R.", "Priya S."].map((name) => (
        <div key={name} className="bg-surface flex items-center justify-between rounded-md p-3">
          <span className="text-small font-semibold">{name}</span>
          <span className="bg-metal text-caption rounded-pill px-3 py-1 font-bold">Approve</span>
        </div>
      ))}
    </div>
  );
}

const rise = (ms: number): React.CSSProperties =>
  ({ "--rise-delay": `${String(ms)}ms` }) as React.CSSProperties;

/**
 * `/install` and `/install/shops` (DI-06): one full-viewport section whose only job is installing the web app, on
 * the obsidian stage (DESIGN §3, §6; install-page.css). The action is the P5-03 install flow (`InstallAction`).
 */
export function InstallLanding({
  audience,
  qr,
  playUrl,
}: {
  audience: InstallAudience;
  qr: { size: number; d: string };
  /** The Google Play listing when it is live (customers only). */
  playUrl?: string | undefined;
}): React.JSX.Element {
  const copy = INSTALL_COPY[audience];
  return (
    <main
      id="main"
      data-page={audience === "customers" ? "install" : "install-shops"}
      className="install-stage flex min-h-[100dvh] flex-1 flex-col px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[max(32px,env(safe-area-inset-bottom))] md:px-8"
    >
      <Link
        href="/"
        prefetch={false}
        className="text-h3 inline-flex min-h-11 items-center gap-2 self-start"
        data-testid="install-home"
      >
        <span className="install-gold grid size-10 place-items-center">
          <Icon icon={Crown} size={24} />
        </span>
        Moz Rewards
      </Link>
      <div className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-10 py-8 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="install-rise flex flex-col" style={rise(0)}>
            <p className="m-eyebrow">{copy.eyebrow}</p>
            <h1 className="m-sec">{copy.title}</h1>
            <p className="install-lede m-lede">{copy.lede}</p>
          </div>
          <InstallAction
            appName={copy.appName}
            openHref={copy.open.href}
            openLabel={copy.open.label}
            qr={qr}
          />
          <ul className="flex flex-wrap gap-3" aria-label="What you get">
            {copy.chips.map((chip, i) => (
              <li key={chip.label} className="install-rise" style={rise(80 + i * 60)}>
                <Card
                  variant="dark"
                  gilded
                  lift
                  className="flex min-h-11 items-center gap-2 rounded-full px-4 py-2"
                  data-testid="install-chip-benefit"
                >
                  <span className="install-gold">
                    <Icon icon={chip.icon} size={18} />
                  </span>
                  <span className="install-chip-label text-small font-semibold">{chip.label}</span>
                </Card>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-3">
            {playUrl && audience === "customers" ? (
              <a
                href={playUrl}
                className="install-link text-body self-start font-semibold"
                data-testid="install-play"
                rel="noopener"
              >
                Get it on Google Play
              </a>
            ) : null}
            {/* A full page load, not a client navigation: the browser must read the other page's manifest
                afresh, or a prompt it offered here would install this page's app. */}
            <a
              href={copy.other.href}
              className="install-link text-small inline-flex min-h-11 items-center self-start font-semibold"
              data-testid="install-other"
            >
              {copy.other.label}
            </a>
          </div>
        </div>
        <div className="install-rise flex justify-center" style={rise(60)} aria-hidden="true">
          <div className="install-float">
            <Card variant="dark" gilded className="install-phone">
              <Screen audience={audience} />
            </Card>
          </div>
        </div>
      </div>
    </main>
  );
}
