"use client";

import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ResponsiveDialog } from "@/components/ui/ResponsiveDialog";
import {
  DEMO_BADGE_LABEL,
  DEMO_NOTICE,
  DEMO_TERMS_PATH,
  isDemoNoticeHidden,
  rememberSeen,
  shouldAutoOpen,
} from "@/lib/demo-notice";
import "./demo-notice.css";

/** Shown by itself once this page load (storage blocked: the root layout never remounts, so this holds per load). */
let shownThisLoad = false;
const storage = (): Storage => window.localStorage;

/**
 * The international demo's badge and notice (DI-04), rendered only while `DEMO_MODE` is on (root layout). A small
 * "Demo version" pill in its own row at the top of every customer, shop and public page (never the admin console; in
 * the page's flow, so it covers no button, nav or dock at any width: DECISIONS 22 Dec) opens the notice; the
 * first visit on a device opens it by itself. Continue, Esc, the close button and the backdrop close it, with no
 * network call. Motion: the existing overlay tier only (fades only under reduced motion).
 */
export function DemoNotice(): React.JSX.Element | null {
  const hidden = isDemoNoticeHidden(usePathname());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (hidden || !shouldAutoOpen(storage, shownThisLoad)) return;
    shownThisLoad = true;
    // The first visit opens it without a tap, in the frame after hydration (storage is client-only; showModal stays
    // out of the hydration commit).
    let fired = false;
    const frame = requestAnimationFrame(() => {
      fired = true;
      setOpen(true);
    });
    return () => {
      // Cancelled before it showed (an unmount, or straight to the admin console): it may still show later.
      if (fired) return;
      cancelAnimationFrame(frame);
      shownThisLoad = false;
    };
  }, [hidden]);

  if (hidden) return null;
  const close = (): void => {
    rememberSeen(storage);
    setOpen(false);
  };
  return (
    <div className="demo-bar">
      <button
        type="button"
        className="demo-badge"
        data-demo-badge=""
        data-testid="demo-badge"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon icon={FlaskConical} size={14} />
        {DEMO_BADGE_LABEL}
      </button>
      <ResponsiveDialog
        open={open}
        onClose={close}
        title={DEMO_NOTICE.title}
        className="lg:w-[560px] lg:max-w-full"
        footer={
          <Button block celebrate={false} onClick={close} data-testid="demo-notice-continue">
            Continue
          </Button>
        }
      >
        <div className="flex flex-col gap-3" data-testid="demo-notice">
          {DEMO_NOTICE.paragraphs.map((p) => (
            <p key={p} className="text-body">
              {p}
            </p>
          ))}
          <Link
            href={DEMO_TERMS_PATH}
            prefetch={false}
            onClick={close}
            className="text-small hit-44 inline-flex min-h-11 items-center self-start font-semibold underline underline-offset-2"
          >
            Read the demo terms
          </Link>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
