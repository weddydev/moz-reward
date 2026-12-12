import { Globe, MessageCircle } from "lucide-react";
import { buttonClasses } from "@/components/ui/button-classes";
import { Icon } from "@/components/ui/Icon";
import {
  SOCIAL_LABEL,
  SOCIAL_NETWORKS,
  type SocialLinks,
  type SocialNetwork,
} from "@/lib/social-links";

/** Line glyphs in the icon set's style (24 grid, 1.8 stroke); the icon library ships no brand marks. */
function Glyph({
  network,
}: {
  network: Exclude<SocialNetwork, "whatsapp" | "website">;
}): React.JSX.Element {
  const paths: Record<typeof network, React.ReactNode> = {
    instagram: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" />
      </>
    ),
    facebook: <path d="M15 3h-2.5A3.5 3.5 0 0 0 9 6.5V21M6 10.5h8" />,
    tiktok: <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5M14 3c.5 2.6 2.4 4.5 5 4.6" />,
    x: <path d="M4 4l16 16M20 4L4 20" />,
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[network]}
    </svg>
  );
}

/**
 * fix-qa-1212 Visitor 3: the shop's social links as round icon buttons (44 px, DESIGN §13), each opening the
 * network in a new tab. Only links that passed `readSocialLinks` reach here; none set → nothing rendered.
 */
export function SocialIcons({
  links,
  shopName,
}: {
  links: SocialLinks;
  shopName: string;
}): React.JSX.Element | null {
  const set = SOCIAL_NETWORKS.filter((n) => links[n]);
  if (set.length === 0) return null;
  return (
    <ul
      className="flex flex-wrap gap-2"
      aria-label={`${shopName} online`}
      data-testid="landing-social"
    >
      {set.map((network) => (
        <li key={network}>
          <a
            href={links[network]}
            target="_blank"
            rel="noopener noreferrer nofollow"
            aria-label={`${shopName} on ${SOCIAL_LABEL[network]}`}
            data-network={network}
            className={buttonClasses({
              variant: "orbit",
              size: 46,
              className: "aspect-square !px-0",
            })}
          >
            {network === "whatsapp" ? (
              <Icon icon={MessageCircle} size={20} />
            ) : network === "website" ? (
              <Icon icon={Globe} size={20} />
            ) : (
              <Glyph network={network} />
            )}
          </a>
        </li>
      ))}
    </ul>
  );
}
