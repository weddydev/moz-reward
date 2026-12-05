import { AwardCapCard } from "@/features/admin/content/AwardCapCard";
import { ReviewHelpCard } from "@/features/admin/content/ReviewHelpCard";
import { gateAdminRoute } from "@/server/portal/gate";
import { readAwardCapCard } from "@/server/services/award-cap";
import { readReviewHelpCard } from "@/server/services/review-help-daily";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Content settings" };
export const dynamic = "force-dynamic";

/**
 * Admin Content settings (PRODUCT §16): admin owner and moderator (the shared gate answers every other role before
 * anything streams). First card: the platform cap per award (C-97, P2-15 plan §5), editable by the owner after a
 * step-up, read-only for a moderator. Second: review help (C-205, P3-02b), its switch and drafts per customer per day,
 * the same split. Categories, keywords, templates and game settings join with their phases. The
 * main landmark is the admin shell's.
 */
export default async function AdminContentPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/content");
  const [card, reviewHelp] = await Promise.all([
    readAwardCapCard(scope),
    readReviewHelpCard(scope),
  ]);
  return (
    // The admin's one content width (max-w-6xl, like every admin page); the cards keep a readable measure inside it.
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      <div className="flex max-w-3xl flex-col gap-1">
        <h1 className="text-h1">Content settings</h1>
        <p className="text-body text-ink-2">Platform-wide settings every shop works within.</p>
      </div>
      <div className="flex max-w-3xl flex-col gap-5">
        <AwardCapCard
          cap={{ pence: card.pence, gold: card.gold, stored: card.stored }}
          editable={card.editable}
        />
        <ReviewHelpCard card={reviewHelp} />
      </div>
    </div>
  );
}
