import { PhotoGuard } from "@/components/ui/PhotoGuard";
import { ShopCoin } from "@/components/ui/ShopCoin";
import type { OfferCard } from "@/lib/offers/feed";

/**
 * An offer's 16:9 banner, whole. Decorative: the title beside it says what it shows. `eager`: on the first screen,
 * asked for at once; `priority`: the page's largest photo, at high fetch priority (defaults to `eager`). Without a
 * photo, or when it can't load, the shop's coin stands in the same box.
 */
export function OfferBanner({
  offer,
  sizes,
  eager = false,
  priority = eager,
}: {
  offer: Pick<OfferCard, "banner" | "shopName">;
  sizes: string;
  eager?: boolean;
  priority?: boolean;
}): React.JSX.Element {
  const coin = (
    <span className="m-offer-nophoto">
      <ShopCoin name={offer.shopName} size={56} />
    </span>
  );
  if (!offer.banner) return coin;
  return (
    <PhotoGuard src={offer.banner.url} fallback={coin}>
      {/* Banners are already sized variants on the CDN (ARCHITECTURE §8). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={offer.banner.url}
        srcSet={offer.banner.srcSet || undefined}
        sizes={sizes}
        alt=""
        width={1600}
        height={900}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        {...(priority ? { fetchPriority: "high" as const } : {})}
      />
    </PhotoGuard>
  );
}
