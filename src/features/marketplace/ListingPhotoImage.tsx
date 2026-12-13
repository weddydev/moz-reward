import type { ListingPhoto } from "@/lib/marketplace/feed";

/**
 * A listing photo (already sized variants on `cdn.`). Decorative: the title says what. Its own module, without the
 * category glyphs, so the listing page's gallery (a client component) ships no icon set (P4-10 criterion 6).
 */
export function ListingPhotoImage({
  photo,
  sizes,
  eager = false,
}: {
  photo: ListingPhoto;
  sizes: string;
  eager?: boolean;
}): React.JSX.Element {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={photo.url}
      srcSet={photo.srcSet || undefined}
      sizes={sizes}
      alt=""
      width={photo.width}
      height={photo.height}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      {...(eager ? { fetchPriority: "high" as const } : {})}
    />
  );
}
