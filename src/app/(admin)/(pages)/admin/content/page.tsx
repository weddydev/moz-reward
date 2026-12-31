import { AwardCapCard } from "@/features/admin/content/AwardCapCard";
import { BannerTextsCard } from "@/features/admin/content/BannerTextsCard";
import { CategoriesCard } from "@/features/admin/content/CategoriesCard";
import { GameSettingsCard } from "@/features/admin/content/GameSettingsCard";
import { PhraseListCard } from "@/features/admin/content/PhraseListCard";
import { PlatformSwitchesCard } from "@/features/admin/content/PlatformSwitchesCard";
import { ReviewAccessCard } from "@/features/admin/content/ReviewAccessCard";
import { ReviewChipsCard } from "@/features/admin/content/ReviewChipsCard";
import { ReviewHelpCard } from "@/features/admin/content/ReviewHelpCard";
import { ALLOWED_EXCEPTIONS_MAX, PROHIBITED_KEYWORDS_MAX } from "@/lib/content-settings";
import { activeChips } from "@/lib/feedback";
import { gateAdminRoute } from "@/server/portal/gate";
import { readAwardCapCard } from "@/server/services/award-cap";
import { readContentSettingsEditor } from "@/server/services/content-settings-admin";
import { readGamePlatformSettingsCard } from "@/server/services/game";
import { readPlatformSwitches } from "@/server/services/platform-switches";
import { readReviewAccessCard } from "@/server/services/review-access-card";
import { readReviewHelpCard } from "@/server/services/review-help-daily";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Content settings" };
export const dynamic = "force-dynamic";

/**
 * Admin Content settings (PRODUCT §16): admin owner and moderator (the shared gate answers every other role before
 * anything streams). First card: the platform cap per award (C-97, P2-15 plan §5), editable by the owner after a
 * step-up, read-only for a moderator. Second: review help (C-205, P3-02b), its switch and drafts per customer per day,
 * the same split. Then the P4-09 editors (plan §5), owner and moderator alike except Stack the Gold (owner only):
 * marketplace categories, review chips, prohibited keywords, allowed phrases, banner template texts, game settings
 * (two columns from xl, P4-C close). Last, the platform's switches (fu-A-switches) and the Google Play reviewers' sign-in (W7), the owner's to set.
 * Each editor card is keyed by the version it opened on, so a save or a reload opens it again on the stored value.
 * The main landmark is the admin shell's.
 */
export default async function AdminContentPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/content");
  const [card, reviewHelp, editor, game, switches, reviewAccess] = await Promise.all([
    readAwardCapCard(scope),
    readReviewHelpCard(scope),
    readContentSettingsEditor(scope),
    readGamePlatformSettingsCard(scope),
    readPlatformSwitches(scope),
    readReviewAccessCard(scope),
  ]);
  const s = editor.settings;
  const key = (version: string | null): string => version ?? "default";
  return (
    // The admin's one content width (max-w-6xl, like every admin page); from xl the cards share it in two columns.
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8">
      <div className="flex max-w-3xl flex-col gap-1">
        <h1 className="text-h1">Content settings</h1>
        <p className="text-body text-ink-2">Platform-wide settings every shop works within.</p>
      </div>
      {/* P4-C close (design review MEDIUM 3, DECISIONS 12 Dec): from xl the cards sit in two columns, related cards
          side by side (cap and review help, the two label lists, the two phrase lists), so the page uses the admin
          width instead of one 48rem column; the banner texts (a grid of their own) take both columns. One column
          below xl, in the same order (the reading order is the visual order). */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2 xl:items-start">
        <AwardCapCard
          cap={{ pence: card.pence, gold: card.gold, stored: card.stored }}
          editable={card.editable}
        />
        <ReviewHelpCard card={reviewHelp} />
        <CategoriesCard
          key={`cat-${key(s.marketplace_categories.version)}`}
          categories={s.marketplace_categories.value}
          use={editor.categoryUse}
          version={s.marketplace_categories.version}
        />
        <ReviewChipsCard
          key={`chips-${key(s.review_chips.version)}`}
          chips={activeChips(s.review_chips.value)}
          version={s.review_chips.version}
        />
        <PhraseListCard
          key={`kw-${key(s.prohibited_keywords.version)}`}
          settingKey="prohibited_keywords"
          title="Prohibited keywords"
          description="A new or edited listing whose title or description contains one of these is held for review. Spelling tricks like v4pe count as the same word."
          fieldLabel="Prohibited keywords"
          phrases={s.prohibited_keywords.value}
          max={PROHIBITED_KEYWORDS_MAX}
          maxLength={60}
          version={s.prohibited_keywords.version}
          testId="content-keywords"
        />
        <PhraseListCard
          key={`ex-${key(s.allowed_keyword_exceptions.version)}`}
          settingKey="allowed_keyword_exceptions"
          title="Allowed phrases"
          description="A prohibited keyword inside one of these phrases doesn't hold a listing (for example “vapour barrier”)."
          fieldLabel="Allowed phrases"
          phrases={s.allowed_keyword_exceptions.value}
          max={ALLOWED_EXCEPTIONS_MAX}
          maxLength={80}
          version={s.allowed_keyword_exceptions.version}
          testId="content-exceptions"
        />
        <div className="xl:col-span-2">
          <BannerTextsCard
            key={`banner-${key(s.banner_template_texts.version)}`}
            texts={s.banner_template_texts.value}
            version={s.banner_template_texts.version}
          />
        </div>
        <GameSettingsCard
          key={`game-${game.version}`}
          settings={{
            eligiblePlaysPerDay: game.eligiblePlaysPerDay,
            bonusMaxGold: game.bonusMaxGold,
            thresholdMin: game.thresholdMin,
            thresholdMax: game.thresholdMax,
          }}
          version={game.version}
          editable={game.editable}
        />
        <PlatformSwitchesCard flags={switches.flags} editable={switches.editable} />
        <ReviewAccessCard card={reviewAccess} />
      </div>
    </div>
  );
}
