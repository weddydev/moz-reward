import { Cake, Eye, Settings2, Target } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { SuggestionActions } from "@/features/suggestions/SuggestionActions";
import { SuggestionSettingsForm } from "@/features/suggestions/SuggestionSettings";
import {
  contextLine,
  inboxGroups,
  KIND_LABEL,
  memberLabel,
  outcomeOf,
  runsText,
  SECTION_IDS,
} from "@/features/suggestions/view";
import { cx } from "@/lib/cx";
import { formatDate } from "@/lib/format-date";
import type { SuggestionKind } from "@/lib/suggestions";
import { gateShopRoute } from "@/server/portal/gate";
import { readShopCountry } from "@/server/repos/shop-settings";
import type { InboxSuggestion } from "@/server/repos/suggestions";
import { readPlanView } from "@/server/services/plan-guard";
import { loadSuggestionsInbox } from "@/server/services/suggestions";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Suggestions" };

const KIND_ICON: Record<SuggestionKind, LucideIcon> = { birthday: Cake, winback: Target };
const KIND_TINT: Record<SuggestionKind, string> = {
  birthday: "bg-champagne text-gold-deep",
  winback: "bg-surface-2 text-ink",
};

/**
 * The Suggestions inbox (P3-10; PRODUCT §10, §14): birthday and win-back drafts the jobs made, each a private offer
 * waiting for the owner's Send / Edit and send / Skip. Nothing sends by itself. Staff (and an admin's view) read it
 * with no action buttons; every action checks the role again. Below: the latest decisions, a "not sent" saying why.
 * Beside: the owner's win-back threshold and templates.
 */
export default async function ShopSuggestionsPage(): Promise<React.JSX.Element> {
  const { shopId, scope, role, viewAs } = await gateShopRoute("/dashboard/suggestions");
  const now = new Date();
  const canDecide = role === "owner" && !viewAs;
  const [{ open, recent, settings }, planView, country] = await Promise.all([
    loadSuggestionsInbox(scope),
    canDecide ? readPlanView(scope, now) : null,
    readShopCountry(scope),
  ]);
  const groups = inboxGroups(open);
  const sendLock = planView?.locks.offer ?? null;
  const editLock = planView?.locks.edit ?? null;

  const sections: { kind: SuggestionKind; title: string; text: string; empty: string }[] = [
    {
      kind: "birthday",
      title: "Birthdays",
      text: "Members with a birthday in the next 7 days.",
      empty: "No birthdays coming up.",
    },
    {
      kind: "winback",
      title: "Win-back",
      text: `Members who haven't visited for ${String(settings.winbackDays)} days or more.`,
      empty: "Nobody to win back right now.",
    },
  ];

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 lg:py-8"
      data-testid="suggestions-page"
      data-can-decide={canDecide ? "true" : "false"}
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-h1">Suggestions</h1>
        <p className="text-body text-ink-2">
          Birthday and win-back ideas for your members. Nothing is sent until{" "}
          {canDecide ? "you choose" : "the owner chooses"}.
        </p>
      </header>

      {!canDecide ? (
        <Card className="flex items-start gap-3 p-4" data-testid="suggestions-read-only">
          <Icon icon={Eye} className="text-ink-2 mt-0.5" />
          <p className="text-body">
            Only the shop&apos;s owner can send or skip suggestions. You can see what&apos;s
            waiting.
          </p>
        </Card>
      ) : sendLock ? (
        <div
          role="status"
          className="border-warning bg-warning-tint rounded-2xl border p-4"
          data-testid="suggestions-locked"
        >
          <p className="text-body">{sendLock}</p>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-6">
          {sections.map((s) => {
            const rows = groups[s.kind];
            return (
              <section
                key={s.kind}
                id={SECTION_IDS[s.kind]}
                aria-labelledby={`${SECTION_IDS[s.kind]}-title`}
                className="flex scroll-mt-24 flex-col gap-3"
                data-testid={`suggestions-${s.kind}`}
              >
                <div className="flex flex-col">
                  <h2 id={`${SECTION_IDS[s.kind]}-title`} className="text-h2">
                    {s.title}
                    <span className="tabular text-ink-2">{` (${String(rows.length)})`}</span>
                  </h2>
                  <p className="text-small text-ink-2">{s.text}</p>
                </div>
                {rows.length > 0 ? (
                  <ul className="flex flex-col gap-3">
                    {rows.map((row) => (
                      <li key={row.id}>
                        <SuggestionCard
                          row={row}
                          now={now}
                          country={country}
                          actions={
                            canDecide ? (
                              <SuggestionActions
                                shopId={shopId}
                                suggestionId={row.id}
                                name={memberLabel(row.member)}
                                draft={row.draft}
                                sendLock={sendLock}
                                skipLock={editLock}
                              />
                            ) : null
                          }
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="bg-surface-2 text-body text-ink-2 rounded-xl px-4 py-3">
                    {s.empty}
                  </p>
                )}
              </section>
            );
          })}

          <section
            aria-labelledby="recent-title"
            className="flex flex-col gap-3"
            data-testid="suggestions-recent"
          >
            <div className="flex flex-col">
              <h2 id="recent-title" className="text-h2">
                Recently dealt with
              </h2>
              <p className="text-small text-ink-2">
                What happened to the latest suggestions, and why.
              </p>
            </div>
            {recent.length > 0 ? (
              <Card className="p-2">
                <ul className="divide-line flex flex-col divide-y">
                  {recent.map((row) => (
                    <RecentRow key={row.id} row={row} country={country} />
                  ))}
                </ul>
              </Card>
            ) : (
              <p className="bg-surface-2 text-body text-ink-2 rounded-xl px-4 py-3">
                Nothing yet. Sent and skipped suggestions show here.
              </p>
            )}
          </section>
        </div>

        <Card className="flex min-w-0 flex-col gap-4 p-4 lg:p-5" data-testid="suggestions-settings">
          <div className="flex items-start gap-3">
            <span className="text-gold-deep mt-0.5" aria-hidden="true">
              <Icon icon={Settings2} size={24} />
            </span>
            <div className="flex min-w-0 flex-col">
              <h2 className="text-h3">Settings</h2>
              <p className="text-small text-ink-2">When win-back drafts appear, and their text.</p>
            </div>
          </div>
          {canDecide ? (
            <SuggestionSettingsForm
              shopId={shopId}
              winbackDays={settings.winbackDays}
              templates={settings.templates}
              lock={editLock}
            />
          ) : (
            <dl className="text-body flex flex-col gap-2" data-testid="suggestion-settings-view">
              <div>
                <dt className="text-small text-ink-2">Win-back after</dt>
                <dd>{settings.winbackDays} days without a visit</dd>
              </div>
              <div>
                <dt className="text-small text-ink-2">Templates</dt>
                <dd>
                  Birthday: {settings.templates.birthday ? "the owner's own" : "our default"} ·
                  Win-back: {settings.templates.winback ? "the owner's own" : "our default"}
                </dd>
              </div>
            </dl>
          )}
        </Card>
      </div>
    </div>
  );
}

function KindIcon({ kind }: { kind: SuggestionKind }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cx("grid size-11 shrink-0 place-items-center rounded-full", KIND_TINT[kind])}
    >
      <Icon icon={KIND_ICON[kind]} size={20} />
    </span>
  );
}

function SuggestionCard({
  row,
  now,
  country,
  actions,
}: {
  row: InboxSuggestion;
  now: Date;
  country: string;
  actions: React.ReactNode;
}): React.JSX.Element {
  return (
    <Card
      className="flex flex-col gap-3 p-4"
      data-testid="suggestion"
      data-kind={row.kind}
      data-suggestion-id={row.id}
    >
      <div className="flex min-w-0 items-start gap-3">
        <KindIcon kind={row.kind} />
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-h3 min-w-0 [overflow-wrap:anywhere]" dir="auto">
              {memberLabel(row.member)}
            </span>
            {row.member ? (
              <span className="text-small text-ink-2 tabular">{row.member.memberId}</span>
            ) : null}
          </p>
          <p className="text-small text-ink-2">{contextLine(row, now, country)}</p>
        </div>
        <Badge tone={row.kind === "birthday" ? "happy-hour" : "neutral"} className="shrink-0">
          {KIND_LABEL[row.kind]}
        </Badge>
      </div>
      <div
        className="bg-surface-2 flex flex-col gap-1 rounded-xl px-4 py-3"
        data-testid="suggestion-draft-view"
      >
        <p className="text-body font-semibold [overflow-wrap:anywhere]" dir="auto">
          {row.draft.title}
        </p>
        <p className="text-small [overflow-wrap:anywhere]" dir="auto">
          {row.draft.description}
        </p>
        {row.draft.terms ? (
          <p className="text-small text-ink-2 [overflow-wrap:anywhere]" dir="auto">
            Terms: {row.draft.terms}
          </p>
        ) : null}
        <p className="text-small text-ink-2">{runsText(row.draft.validDays)}</p>
      </div>
      {actions}
    </Card>
  );
}

function RecentRow({
  row,
  country,
}: {
  row: InboxSuggestion;
  country: string;
}): React.JSX.Element | null {
  if (row.status === "open") return null;
  const outcome = outcomeOf(row.status);
  return (
    <li
      className="flex flex-col gap-1 px-3 py-3 sm:flex-row sm:items-center sm:gap-4"
      data-testid="suggestion-recent"
      data-status={row.status}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <KindIcon kind={row.kind} />
        <div className="flex min-w-0 flex-col">
          <p className="text-body min-w-0 truncate font-semibold" dir="auto">
            {memberLabel(row.member)}
          </p>
          <p className="text-small text-ink-2">
            {KIND_LABEL[row.kind]} · {outcome.text}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 pl-14 sm:pl-0">
        <Badge tone={outcome.tone}>{outcome.label}</Badge>
        {row.decidedAt ? (
          <span className="text-small text-ink-2 whitespace-nowrap">
            {formatDate(row.decidedAt, country)}
          </span>
        ) : null}
      </div>
    </li>
  );
}
