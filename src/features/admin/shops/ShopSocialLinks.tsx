"use client";

import { ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/Toast";
import {
  SOCIAL_LABEL,
  SOCIAL_NETWORKS,
  type SocialLinks,
  type SocialNetwork,
} from "@/lib/social-links";
import { removeShopSocialLinkAction } from "./actions";
import { problemOf, ReasonDialog } from "../ReasonDialog";

/**
 * P5-14: the links on a shop's public page, written out in full so an admin sees where each goes, with a Remove that
 * asks for a reason (`canRemove`: not on an archived shop). The server checks it all again.
 */
export function ShopSocialLinks({
  shopId,
  shopName,
  links,
  canRemove,
}: {
  shopId: string;
  shopName: string;
  links: SocialLinks;
  canRemove: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const [removing, setRemoving] = useState<SocialNetwork | null>(null);
  // The dialog keeps its words while it closes.
  const [named, setNamed] = useState<SocialNetwork>("website");
  // The link on screen when Remove was pressed: the server refuses when the owner has changed it since.
  const [shown, setShown] = useState("");
  const set = SOCIAL_NETWORKS.filter((n) => links[n]);

  return (
    <div data-testid="shop-social">
      <h3 className="text-small text-ink-2 font-sans font-normal">Social links</h3>
      {set.length === 0 ? (
        <p className="text-body">—</p>
      ) : (
        <ul className="divide-line flex flex-col divide-y">
          {set.map((network) => (
            <li
              key={network}
              className="flex items-center justify-between gap-3 py-1"
              data-testid="shop-social-row"
              data-network={network}
            >
              <div className="min-w-0 py-1">
                <span className="text-small text-ink-2 block">{SOCIAL_LABEL[network]}</span>
                <a
                  href={links[network]}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="text-body [overflow-wrap:anywhere] underline underline-offset-2"
                >
                  {links[network]}
                  <Icon icon={ExternalLink} size={14} className="ml-1 inline-block align-[-2px]" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </div>
              {canRemove ? (
                <Button
                  size={46}
                  variant="ghost"
                  className="-mr-5 shrink-0"
                  aria-label={`Remove ${SOCIAL_LABEL[network]} link`}
                  onClick={() => {
                    setNamed(network);
                    setShown(links[network] ?? "");
                    setRemoving(network);
                  }}
                  data-testid="social-remove"
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog
        open={removing !== null}
        title={`Remove the ${SOCIAL_LABEL[named]} link?`}
        description={`It disappears from ${shopName}'s page at once. The shop isn't told, and its owner can add a link again in Settings.`}
        confirm="Remove link"
        destructive
        testId="social-remove"
        onClose={() => {
          setRemoving(null);
        }}
        submit={async (reason) => {
          const res = await removeShopSocialLinkAction({
            shopId,
            network: named,
            link: shown,
            reason,
          });
          if (!res.ok) return problemOf(res.error);
          setRemoving(null);
          toast(`${SOCIAL_LABEL[named]} link removed`, "success");
          router.refresh();
          return null;
        }}
      />
    </div>
  );
}
