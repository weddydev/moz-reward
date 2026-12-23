import {
  CalendarX,
  ChevronRight,
  Clock,
  Download,
  Info,
  MapPin,
  Navigation,
  PartyPopper,
  Phone,
  Receipt,
  Settings,
} from "lucide-react";
import { IngotPour } from "@/components/motion/IngotPour";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { MiniVault } from "@/components/ui/MiniVault";
import { FileDownloadButton } from "@/features/files/FileDownloadButton";
import {
  addressLine,
  areaLine,
  knownStatusLabel,
  shopAddressParts,
  weekRows,
} from "@/features/landing/view";
import { MemberQrCard } from "@/features/member-card/MemberQrCard";
import { owedText, type VaultView } from "@/features/vault/view";
import { AVAILABILITY_TEXT } from "@/features/wallet/view";
import type { MemberId } from "@/lib/brand";
import { formatMemberId } from "@/lib/code-format";
import { cx } from "@/lib/cx";
import { formatMonthYear } from "@/lib/format-date";
import { directionsUrl, telHref } from "@/lib/shop-links";
import { shopDate } from "@/lib/time";
import type { ShopLandingData } from "@/server/repos/shops";
import { MembershipControls } from "./MembershipControls";
import { ReceiptOpen } from "./ReceiptOpen";
import { type OpenRequestView, RequestPoints } from "./RequestPoints";
import { SHOP_PAGE_CLASS, ShopPageHeader } from "./ShopPageHeader";
import { leaveRestoreBy, type ReceiptRow, upcomingClosures, vaultCardText } from "./view";

type Live = Extract<ShopLandingData, { kind: "live" }>;

/**
 * The customer's shop page, screen 4 (DESIGN §15, PRODUCT §4; P1-09, Molten PD-11). Cover, logo and name (the
 * parts that rise in the gold wipe), open status, Directions and Call; the member's compact Gold Vault line (the
 * reference's mini vault: its bar fills in the wipe, C-80); then two columns from 1024px: the
 * Gold Vault card (the pour on every view), the member ID and recent receipts on the left; the shop's details
 * and the member's own settings (mute, leave) on the right. A non-member (never joined, or left) sees the
 * join CTA in place of the member sections. Request points or the pending request sits under the mini vault, as
 * in the reference (P1-11). Recent receipts lists the member's last receipts here (P1-12; the PDF download
 * arrives with the receipt job). The member card with the live member QR (P1-14). The offers carousel hides when the shop has none (P3-05). "Rate your visit" (P3-01) shows while the shop is live.
 * "Invite a friend" (P3-11) shows while the shop is live with referrals on.
 * Server component; the pour and the settings are the only client parts.
 */
export function MemberShopPage({
  shop,
  details,
  member,
  vault,
  welcome,
  join,
  now,
  availability = "live",
  request = null,
  offersPrompt = null,
  receipts = [],
  offers = null,
  rate = null,
  feedback = null,
  invite = null,
}: {
  shop: { shopId: string; name: string; logoUrl: string | null; muted: boolean };
  /** The shop's public profile (cached landing data); null while the shop is suspended or closed. */
  details: Live | null;
  /** The member's card, or null for a non-member (who gets `join` instead of the member sections). */
  member: { memberId: MemberId; fullName: string; createdAt: Date } | null;
  /** The Gold Vault card; null when the shop has no programme yet. */
  vault: VaultView | null;
  welcome: boolean;
  /** The join CTA (with its sheet) for a non-member. */
  join?: React.ReactNode;
  now: Date;
  /** A member's shop that is suspended or closed: its state, as on the Wallet card, and what it means. */
  availability?: "live" | "suspended" | "closed";
  /**
   * P1-11: the member's open request (or none) when the shop takes requests (live, with a programme); null hides
   * the button (the availability note or the Vault card says why).
   */
  request?: { open: OpenRequestView | null; userId: string; country?: string } | null;
  /** The "Get offers" card, right after the points request (demo fix, 23 Dec: it was low on the page). */
  offersPrompt?: React.ReactNode;
  /** P1-12: the member's latest receipts at this shop, newest first. */
  receipts?: readonly ReceiptRow[];
  /** P3-05 (C-74): the shop's running offers; null when it has none. */
  offers?: React.ReactNode;
  /** P3-01: the "Rate your visit" row; null for a non-member or a shop that is away. */
  rate?: React.ReactNode;
  /** P3-03: the member's private feedback and the shop's replies; null when they sent none. */
  feedback?: React.ReactNode;
  /** P3-11: the member's "Invite a friend" card; null when the shop isn't live or has referrals off. */
  invite?: React.ReactNode;
}): React.JSX.Element {
  const today = shopDate(now, details?.shop.country);
  const status = details ? knownStatusLabel(details, now, details.shop.country) : null;
  const directions = details ? directionsUrl(details.shop.location) : null;
  const tel = details ? telHref(details.shop.phone) : null;

  return (
    <div className={SHOP_PAGE_CLASS} data-page="member-shop">
      <div className="flex flex-col">
        <ShopPageHeader
          name={shop.name}
          logoUrl={shop.logoUrl}
          coverUrl={details?.shop.coverUrl ?? null}
          meta={details ? areaLine(details.shop.category, details.shop.town) : null}
          rise
        />
        <div className="mt-4 flex flex-col gap-3" data-rise={3}>
          {availability !== "live" ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="closed">
                  <span data-testid="shop-status">{AVAILABILITY_TEXT[availability]}</span>
                </Badge>
              </div>
              {/* PRODUCT §14: suspended takes no requests and redeems nothing (reward validity paused); closed
                  redeems for 30 days after closure. */}
              <p role="status" className="m-note" data-testid="shop-availability">
                {availability === "suspended"
                  ? `${shop.name} is taking a break, so you can't collect or redeem gold here for now. Your gold is safe, and your rewards' time limits are paused until it's back.`
                  : `${shop.name} has closed. You can still redeem rewards you've already unlocked for 30 days after it closed.`}
              </p>
            </>
          ) : status ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={status.tone}>
                <span data-testid="shop-status">{status.text}</span>
              </Badge>
              {member ? <Badge tone="happy-hour">You&rsquo;re a member</Badge> : null}
            </div>
          ) : null}
          {directions || tel ? (
            <div className="flex flex-wrap gap-2" data-testid="shop-contact">
              {directions ? (
                <a
                  href={directions}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClasses({ variant: "orbit" })}
                  data-testid="shop-directions"
                >
                  <Icon icon={Navigation} size={18} /> Directions
                </a>
              ) : null}
              {tel ? (
                <a
                  href={tel}
                  className={buttonClasses({ variant: "orbit" })}
                  data-testid="shop-call"
                >
                  <Icon icon={Phone} size={18} /> Call
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {member && vault ? (
        <div data-rise={4}>
          <MiniVault gold={vault.ingot.gold} target={vault.ingot.size} />
        </div>
      ) : null}

      {/* From lg the consent card stands beside the points request, so it doesn't push the vault down. */}
      <div className="flex flex-col gap-6 empty:hidden lg:flex-row lg:items-start">
        {member && request ? (
          <div data-rise={4} className="lg:w-full lg:max-w-md">
            <RequestPoints
              shopId={shop.shopId}
              shopName={shop.name}
              open={request.open}
              userId={request.userId}
              country={request.country}
            />
          </div>
        ) : null}

        {member && offersPrompt ? (
          <div data-rise={5} className="flex flex-col gap-3 empty:hidden lg:w-full lg:max-w-md">
            {offersPrompt}
          </div>
        ) : null}
      </div>

      {welcome && member ? (
        <Card
          className="flex items-start gap-3 p-5"
          role="status"
          data-testid="join-welcome"
          data-rise={5}
        >
          <Icon icon={PartyPopper} className="text-gold-deep mt-1 shrink-0" />
          <div className="flex flex-col gap-1">
            <p className="text-h2">Welcome to {shop.name}</p>
            <p className="text-body text-ink-2">
              You&rsquo;re a member now. Collect gold on every visit and it builds towards rewards.
            </p>
          </div>
        </Card>
      ) : null}

      {/* Phones: offers first, then each column. From lg the offers head the right column (P3-B close review) while
          the left column spans both rows; the second row takes the left column's extra height, so the offers row
          stays as tall as the offers. */}
      <div
        className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:items-start"
        data-rise={6}
      >
        {offers ? (
          // In a column the strip's phone bleed (16 px past each edge) would spill out of it and cut the cards.
          <div className="m-feed-column min-w-0 lg:col-start-2 lg:row-start-1">{offers}</div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-6 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          {member ? (
            <>
              <VaultCard shopId={shop.shopId} shopName={shop.name} vault={vault} />
              <MemberQrCard
                name={member.fullName}
                memberId={formatMemberId(member.memberId)}
                since={`since ${formatMonthYear(member.createdAt)}`}
              />
              <Card className="flex flex-col gap-3 p-5" data-testid="shop-receipts">
                <h2 className="text-h2 flex items-center gap-2">
                  <Icon icon={Receipt} className="text-gold-deep" /> Recent receipts
                </h2>
                {receipts.length === 0 ? (
                  <EmptyState
                    title="No receipts yet"
                    message="Each time staff approve your gold, the receipt shows here."
                  />
                ) : (
                  <ul className="flex flex-col" aria-label="Recent receipts">
                    {receipts.map((r) => (
                      <li
                        key={r.id}
                        className="border-line flex items-start justify-between gap-3 border-b py-3 last:border-b-0"
                        data-testid="shop-receipt"
                      >
                        <span className="flex min-w-0 flex-col">
                          <ReceiptOpen
                            title={r.title}
                            receipt={r.receipt}
                            pdfHref={r.pdfHref}
                            rateId={rate ? r.id : null}
                          />
                          <span className="text-caption text-ink-2">{r.when}</span>
                          {r.items ? (
                            <span className="text-caption text-ink-2 truncate">{r.items}</span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 flex-col items-end">
                          <span className="text-small text-gold-deep font-semibold tabular-nums">
                            {r.gold}
                          </span>
                          {/* fix-qa-1212 Customer 4: fetched in the page (no JSON in a tab). */}
                          <FileDownloadButton
                            href={r.pdfHref}
                            className="text-caption text-ink-2 hover:text-ink inline-flex min-h-11 min-w-11 items-center justify-center gap-1 underline underline-offset-2"
                            ariaLabel={`Download ${r.title} (PDF)`}
                            testId="shop-receipt-pdf"
                            retry
                          >
                            <Icon icon={Download} className="size-3.5" /> PDF
                          </FileDownloadButton>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          ) : (
            <Card className="flex flex-col gap-4 p-5" data-testid="shop-join">
              <div className="flex flex-col gap-1">
                <h2 className="text-h2">Collect gold at {shop.name}</h2>
                <p className="text-body text-ink-2">
                  Join to collect gold on every visit and unlock rewards.
                </p>
              </div>
              {join}
            </Card>
          )}
        </div>

        <div
          className={cx(
            "flex min-w-0 flex-col gap-6 lg:col-start-2",
            offers ? "lg:row-start-2" : "lg:row-span-2 lg:row-start-1",
          )}
        >
          {rate}
          {invite}
          {feedback}
          {details ? <DetailsCard details={details} today={today} /> : null}
          {member ? (
            <Card className="flex flex-col gap-4 p-5" data-testid="shop-settings">
              <h2 className="text-h2 flex items-center gap-2">
                <Icon icon={Settings} className="text-gold-deep" /> Your membership
              </h2>
              <MembershipControls
                shopId={shop.shopId}
                shopName={shop.name}
                muted={shop.muted}
                restoreBy={leaveRestoreBy(now)}
              />
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The Gold Vault card: the current ingot pours to the member's level on every view (DESIGN §8.2). */
function VaultCard({
  shopId,
  shopName,
  vault,
}: {
  shopId: string;
  shopName: string;
  vault: VaultView | null;
}): React.JSX.Element {
  if (!vault) {
    return (
      <Card className="flex flex-col gap-2 p-5" data-testid="shop-vault">
        <h2 className="text-h2">Your Gold Vault</h2>
        <p className="text-body text-ink-2">
          {shopName} hasn&rsquo;t set up its rewards yet. Check back soon.
        </p>
      </Card>
    );
  }
  const text = vaultCardText(vault);
  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="shop-vault">
      <h2 className="text-h2">Your Gold Vault</h2>
      <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] items-center gap-4">
        <IngotPour gold={vault.ingot.gold} size={vault.ingot.size} seenKey={shopId} />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-h1 tabular-nums" data-testid="shop-vault-percent">
            {text.percent}%
          </p>
          <p className="text-small break-words" data-testid="shop-vault-next">
            {text.next}
          </p>
        </div>
      </div>
      {vault.owed > 0 ? (
        <p className="text-small text-ink-2 break-words" data-testid="shop-vault-owed">
          {owedText(vault.owed)}
        </p>
      ) : null}
      <TransitionLink
        href={`/vault/${shopId}`}
        direction="forward"
        className={buttonClasses({ variant: "orbit", block: true })}
        data-testid="shop-vault-link"
      >
        Open your Gold Vault <Icon icon={ChevronRight} size={18} />
      </TransitionLink>
    </Card>
  );
}

/** Opening hours (today in bold), special closures from today on, address and about (PRODUCT §4). */
function DetailsCard({ details, today }: { details: Live; today: string }): React.JSX.Element {
  const { shop } = details;
  const address = addressLine(shopAddressParts(shop));
  const closures = upcomingClosures(details.closures, today);
  const todayIndex = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  return (
    <Card className="flex flex-col gap-5 p-5" data-testid="shop-details">
      <section className="flex flex-col gap-3" aria-labelledby="shop-hours-title">
        <h2 id="shop-hours-title" className="text-h2 flex items-center gap-2">
          <Icon icon={Clock} className="text-gold-deep" /> Opening hours
        </h2>
        {details.hours.length ? (
          <dl
            className="text-small grid grid-cols-[auto_1fr] gap-x-4 gap-y-1"
            data-testid="shop-hours"
          >
            {weekRows(details.hours).map((row, i) => (
              <div key={row.day} className="contents">
                <dt className={i === todayIndex ? "font-semibold" : "text-ink-2"}>{row.day}</dt>
                <dd className={i === todayIndex ? "font-semibold" : "text-ink-2"}>{row.times}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-small text-ink-2">Opening hours not added yet.</p>
        )}
      </section>

      {closures.length ? (
        <section
          className="flex flex-col gap-2"
          aria-labelledby="shop-closures-title"
          data-testid="shop-closures"
        >
          <h3 id="shop-closures-title" className="text-body flex items-center gap-2 font-semibold">
            <Icon icon={CalendarX} size={18} className="text-gold-deep" /> Special closures
          </h3>
          <ul className="text-small text-ink-2 flex flex-col gap-1">
            {closures.map((c) => (
              <li key={c.date}>
                <span className="text-ink font-semibold">{c.label}</span>
                {c.note ? ` · ${c.note}` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-2" aria-labelledby="shop-address-title">
        <h2 id="shop-address-title" className="text-h2 flex items-center gap-2">
          <Icon icon={MapPin} className="text-gold-deep" /> Address
        </h2>
        <p className="text-small text-ink-2" data-testid="shop-address">
          {address ?? "Address not added yet."}
        </p>
      </section>

      {shop.description ? (
        <section className="flex flex-col gap-2" aria-labelledby="shop-about-title">
          <h2 id="shop-about-title" className="text-h2 flex items-center gap-2">
            <Icon icon={Info} className="text-gold-deep" /> About
          </h2>
          <p className="text-small text-ink-2 break-words" data-testid="shop-about">
            {shop.description}
          </p>
        </section>
      ) : null}
    </Card>
  );
}
