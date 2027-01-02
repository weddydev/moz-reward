import Image from "next/image";
import { photoSrcSets } from "@/lib/uploads";

export { ShopCoin } from "./ShopCoin";

/** Self-hosted photos the image optimiser may serve (next.config `images.localPatterns`): the demo shops'. */
export const OPTIMISED_PHOTO = /^\/demo\/shops\/[a-z0-9-]+\.(jpg|png|webp)$/;

type ShopImageBase = {
  src: string;
  className?: string;
  eager?: boolean;
  /** The page's largest image (the landing cover, its LCP): fetched at high priority. */
  priority?: boolean;
  unoptimized?: boolean;
  testId?: string;
};

/** A logo: a square box in px. A cover: no box (it fills the positioned parent) and the widths it is shown at. */
export type ShopImageProps = ShopImageBase &
  (
    | { /** Square box in px (a logo). */ size: number; sizes?: never }
    | { size?: never; /** The widths the cover is shown at (next/image `sizes`). */ sizes: string }
  );

/**
 * A shop's photo (cover or logo; PD-08). The demo shops' self-hosted photos go through `next/image` (AVIF/WebP at
 * the size shown, DESIGN §12); uploaded photos are already sized variants on the CDN (ARCHITECTURE §8, P2-05), served
 * as a `<picture>` (AVIF, then WebP) whose srcsets come from the stored URL's own set (P5-08 E2, `photoSrcSets`). Decorative (`alt=""`): the shop is named by the text beside it. `fill` covers the positioned
 * parent (cover); otherwise `size` gives the box (logo). `unoptimized` serves the file as it is (the /dev/molten
 * phone, compared pixel for pixel with the reference's own JPEGs).
 *
 * P5-08: a cover must say the widths it is shown at (`sizes`), or the browser assumes the full viewport and fetches
 * a needlessly large file (DESIGN §12); a logo is a fixed box (`size`, 1x/2x). The props type makes both mistakes
 * compile errors.
 */
export function ShopImage({
  src,
  className,
  size,
  sizes,
  eager = false,
  priority = false,
  unoptimized = false,
  testId,
}: ShopImageProps): React.JSX.Element {
  const loading = eager || priority ? "eager" : "lazy";
  const extra = {
    ...(priority ? { fetchPriority: "high" as const } : {}),
    ...(testId ? { "data-testid": testId } : {}),
  };
  if (OPTIMISED_PHOTO.test(src)) {
    return size === undefined ? (
      <Image
        src={src}
        alt=""
        fill
        sizes={sizes}
        loading={loading}
        unoptimized={unoptimized}
        className={className}
        {...extra}
      />
    ) : (
      <Image
        src={src}
        alt=""
        width={size}
        height={size}
        loading={loading}
        unoptimized={unoptimized}
        className={className}
        {...extra}
      />
    );
  }
  const sets = photoSrcSets(src);
  const box = size === undefined ? {} : { width: size, height: size };
  if (!sets) {
    return (
      // An upload from before P5-08 E2 names no siblings: its one (largest WebP) file, as it is.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        {...box}
        loading={loading}
        decoding="async"
        className={className}
        {...extra}
      />
    );
  }
  // Uploaded photos are sized AVIF/WebP variants on the CDN (ARCHITECTURE §8): the browser picks the width shown
  // (a cover's `sizes`, a logo's box), AVIF where it decodes it. `contents`: the <picture> adds no box of its own;
  // `hidden`: nor does the <source>, which would be one more flex item of the card (KI-430).
  const shown = sizes ?? `${String(size)}px`;
  return (
    <picture className="contents">
      {sets.avif ? (
        <source className="hidden" type="image/avif" srcSet={sets.avif} sizes={shown} />
      ) : null}
      <img
        src={src}
        srcSet={sets.webp ?? undefined}
        sizes={shown}
        alt=""
        {...box}
        loading={loading}
        decoding="async"
        className={className}
        {...extra}
      />
    </picture>
  );
}
