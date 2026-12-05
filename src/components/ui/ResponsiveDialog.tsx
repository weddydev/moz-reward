"use client";

import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { Overlay, type OverlayProps } from "./Overlay";

/**
 * A dialog that follows DESIGN §6: a BottomSheet on phones and tablets, a centred Modal from the desktop (lg)
 * breakpoint, the same split the shop portal's sheets use (P2-C close D3). One Overlay whose kind follows the
 * viewport, so a resize never remounts the open dialog's form.
 */
export function ResponsiveDialog(props: OverlayProps): React.JSX.Element | null {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  return <Overlay kind={desktop ? "modal" : "sheet"} {...props} />;
}
