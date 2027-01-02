import { PlanLock, PlanLockNotice } from "@/features/dashboard/PlanLock";
import { saveTaxNumberAction } from "@/features/settings/actions";
import { BusinessCard } from "@/features/settings/BusinessCard";
import { ClosuresCard } from "@/features/settings/ClosuresCard";
import { HoursCard } from "@/features/settings/HoursCard";
import { LocationCard } from "@/features/settings/LocationCard";
import { DeviceCard, NotificationsCard, PlanCard } from "@/features/settings/NotificationsCard";
import { PhotosCard } from "@/features/settings/PhotosCard";
import { ProfileCard } from "@/features/settings/ProfileCard";
import { QuickPicksCard } from "@/features/settings/QuickPicksCard";
import { SocialCard, type SocialView } from "@/features/settings/SocialCard";
import { TaxNumberCard } from "@/features/settings/TaxNumberCard";
import { currencyOf } from "@/lib/money";
import { readSocialLinks, SOCIAL_NETWORKS } from "@/lib/social-links";
import type { UploadVariant } from "@/lib/uploads";
import { pickVariant, publicImageUrl } from "@/server/images/cdn";
import { gateShopRoute } from "@/server/portal/gate";
import { readPlanView } from "@/server/services/plan-guard";
import { readSettingsPage } from "@/server/services/shop-settings";
import { readShopTaxNumber } from "@/server/services/shop-tax-number";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Settings" };

/** A gallery thumbnail: about 480 px wide covers the 2-up grid on a phone at 2× and the 3-up grid on desktop. */
/** The stored links as the form's six fields (blank where none is set). */
function socialView(stored: unknown): SocialView {
  const links = readSocialLinks(stored);
  return Object.fromEntries(SOCIAL_NETWORKS.map((n) => [n, links[n] ?? ""])) as SocialView;
}

function thumbnailUrl(variants: readonly UploadVariant[]): string | null {
  const pick = pickVariant(variants, 480);
  return pick ? publicImageUrl(pick.key) : null;
}

/**
 * The shop's Settings page (P2-05, PRODUCT §14): owners only (the route's roles; the read and every save check
 * again). One card per area, each saving on its own.
 */
export default async function ShopSettingsPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/settings");
  const now = new Date();
  const [{ shop, hours, closures, gallery, today }, planView] = await Promise.all([
    readSettingsPage(scope, now),
    readPlanView(scope, now),
  ]);
  // P2-10: a restricted (or admin-held) shop's settings are read-only; each save's own check stays the wall.
  const editLock = planView?.locks.edit ?? null;
  // IC-5: the owner's own only; an admin viewing as the shop doesn't see it (`readShopTaxNumber` refuses them too).
  const hasTaxNumber = scope.kind === "shop" && shop.country !== "GB";
  const taxNumber = hasTaxNumber ? await readShopTaxNumber(scope, shopId) : null;
  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8"
      data-testid="settings-page"
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Settings</h1>
        <p className="text-body text-ink-2">Your shop’s details, opening hours and photos.</p>
      </div>
      <PlanLockNotice reason={editLock} link={false} />
      {/* The dashboard's one content width (DESIGN §5); two columns of cards from 1280 px, in reading order (at 1024 px half the page cut a web address). */}
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <PlanLock reason={editLock}>
          <ProfileCard
            shopId={shopId}
            initial={{
              name: shop.name,
              tradingName: shop.tradingName ?? "",
              category: shop.category,
              description: shop.description ?? "",
              phone: shop.phone ?? "",
            }}
          />
          <SocialCard shopId={shopId} initial={socialView(shop.socialLinks)} />
          <PhotosCard
            shopId={shopId}
            shopName={shop.name}
            logoUrl={shop.logoUrl}
            coverUrl={shop.coverUrl}
            gallery={gallery.map((g) => ({ id: g.id, url: thumbnailUrl(g.variants) }))}
          />
          <LocationCard
            shopId={shopId}
            locked={editLock !== null}
            initial={{
              addressLine1: shop.addressLine1 ?? "",
              addressLine2: shop.addressLine2 ?? "",
              town: shop.town ?? "",
              postcode: shop.postcode ?? "",
              location: shop.location,
              country: shop.country,
            }}
          />
          <HoursCard shopId={shopId} initial={hours} />
          <ClosuresCard shopId={shopId} initial={closures} today={today} />
          <QuickPicksCard
            shopId={shopId}
            initial={shop.quickPicks}
            currency={currencyOf(shop.country)}
          />
          <BusinessCard
            shopId={shopId}
            initial={{ googlePlaceId: shop.googlePlaceId ?? "", vatNumber: shop.vatNumber ?? "" }}
            country={shop.country}
          />
        </PlanLock>
        {/* Outside the lock: a restricted shop's owner can still remove the number. */}
        {hasTaxNumber ? (
          <TaxNumberCard
            shopId={shopId}
            initial={taxNumber ?? ""}
            save={saveTaxNumberAction}
            locked={editLock !== null}
          />
        ) : null}
        <PlanLock reason={editLock}>
          <NotificationsCard
            shopId={shopId}
            initial={{
              notifyRequests: shop.notifyRequests,
              notifyOwnerApprovals: shop.notifyOwnerApprovals,
              notifyFeedback: shop.notifyFeedback,
              weeklyEmail: shop.weeklyEmail,
            }}
          />
        </PlanLock>
        {/* This device's sound (not a shop setting) and the plan itself stay usable. */}
        <DeviceCard />
        <PlanCard status={planView?.status ?? shop.status} plan={planView?.plan ?? null} />
      </div>
    </div>
  );
}
