import { CalendarDays, ChevronLeft, Coins, Footprints, ShoppingBag } from "lucide-react";
import { notFound } from "next/navigation";
import { TransitionLink } from "@/components/motion";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { MemberNote } from "@/features/customers/MemberNote";
import { PhoneReveal } from "@/features/customers/PhoneReveal";
import { PurchaseHistory } from "@/features/customers/PurchaseHistory";
import { customerView } from "@/features/customers/view";
import { PlanLock, PlanLockNotice } from "@/features/dashboard/PlanLock";
import { SendPrivateOffer } from "@/features/offers/SendPrivateOffer";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { currencyOf, formatMoney } from "@/lib/money";
import { gateShopRoute } from "@/server/portal/gate";
import { readCustomer, readMemberNote, readPurchaseHistory } from "@/server/repos/customers";
import { readShopCountry } from "@/server/repos/shop-settings";
import { readerCanManage } from "@/server/services/offers";
import { readPlanView } from "@/server/services/plan-guard";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customer" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Visits shown on the profile (newest first). */
const HISTORY_ROWS = 20;
const count = new Intl.NumberFormat("en-GB");

/**
 * A member's profile for the shop's team (P2-03, PRODUCT §14, DESIGN §15 screen 16, reference d16): header with
 * member ID, hidden phone (reveal is logged) and join date; visits, spend, average and last visit; Gold Vault
 * progress and tier; purchase history; the team's note; "Send private offer" (P3-06, for those who manage offers). Only this
 * shop's members resolve (the directory definer is scoped by the session's shop): anything else is a 404. A former
 * (erased) member shows no personal data; a member who left shows as left with progress frozen.
 */
export default async function CustomerProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { shopId, scope, role } = await gateShopRoute("/dashboard/customers/[id]");
  const { id: raw } = await params;
  if (!UUID.test(raw)) notFound();
  const membershipId = raw.toLowerCase();
  const now = new Date();
  const [row, country] = await Promise.all([
    readCustomer(scope, membershipId, now),
    readShopCountry(scope),
  ]);
  if (!row) notFound();
  const v = customerView(row, now, country);
  const erased = v.status === "erased";
  const [history, note, planView, canSend] = await Promise.all([
    readPurchaseHistory(scope, membershipId, null, HISTORY_ROWS),
    erased ? Promise.resolve(null) : readMemberNote(scope, row.memberUserId),
    erased ? Promise.resolve(null) : readPlanView(scope, now),
    v.status === "active" ? readerCanManage(scope) : Promise.resolve(false),
  ]);
  // P2-10: a restricted plan pauses note edits (the save's own check stays the wall); Settings is the owner's.
  const noteLock = planView?.locks.edit ?? null;
  const lines = history.map((l) => ({
    id: l.requestId,
    date: formatDate(l.approvedAt, country),
    iso: l.approvedAt.toISOString(),
    items: l.items.length > 0 ? l.items.join(", ") : "—",
    amount: l.amountPence === null ? "—" : formatMoney(l.amountPence, currencyOf(country)),
    gold: `+${count.format(l.gold)}`,
  }));
  const first = erased ? "this member" : v.name.split(" ")[0];

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8"
      data-testid="customer-profile"
      data-status={v.status}
    >
      {/* As tall as the shell's floating Scan button (from lg), so the columns start below it. */}
      <nav aria-label="Breadcrumb" className="text-body flex items-center gap-2 lg:min-h-14">
        <TransitionLink
          href="/dashboard/customers"
          className="text-ink-2 hit-44 inline-flex items-center gap-1 hover:underline"
          data-testid="customer-back"
        >
          <Icon icon={ChevronLeft} size={18} />
          Customers
        </TransitionLink>
        <span aria-hidden="true" className="text-ink-2">
          /
        </span>
        <span className="truncate font-semibold" aria-current="page">
          {v.name}
        </span>
      </nav>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            {erased ? null : <Avatar name={v.name} size={56} />}
            <div className="flex min-w-0 flex-col gap-2">
              <h1 className="text-h1 break-words" data-testid="customer-profile-name">
                {v.name}
              </h1>
              {erased ? (
                <p className="text-body text-ink-2">
                  This member deleted their account. Their visits stay in your totals.
                </p>
              ) : (
                <dl className="text-body flex flex-wrap items-center gap-x-5 gap-y-2">
                  <div className="flex gap-1">
                    <dt className="text-ink-2">Member ID</dt>
                    <dd className="font-mono" data-testid="customer-profile-member-id">
                      {v.memberId ?? "—"}
                    </dd>
                  </div>
                  <div className="flex items-center gap-1">
                    <dt className="sr-only">Phone</dt>
                    <dd>
                      {v.status === "active" ? (
                        <PhoneReveal shopId={shopId} membershipId={membershipId} />
                      ) : (
                        <span className="text-ink-2">Phone hidden</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="text-ink-2">Joined</dt>
                    <dd>{v.joined}</dd>
                  </div>
                </dl>
              )}
              <div className="flex flex-wrap gap-2">
                {v.statusLabel ? (
                  <Badge tone={v.status === "left" ? "warning" : "neutral"}>{v.statusLabel}</Badge>
                ) : null}
                <Badge tone="happy-hour">{v.tier} tier</Badge>
                {v.status === "active" && v.progressPercent >= 75 ? (
                  <Badge tone="business">Close to reward</Badge>
                ) : null}
              </div>
            </div>
          </Card>

          <ul className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Stats">
            <li className="grid min-w-0">
              <KpiCard icon={Footprints} label="Total visits" value={v.visits} />
            </li>
            <li className="grid min-w-0">
              <KpiCard icon={Coins} label="Total spend" value={v.spend} />
            </li>
            <li className="grid min-w-0">
              <KpiCard icon={ShoppingBag} label="Average spend" value={v.averageSpend} />
            </li>
            <li className="grid min-w-0">
              <KpiCard
                icon={CalendarDays}
                label="Last visit"
                value={v.lastVisitAgo ?? "No visits yet"}
              />
            </li>
          </ul>

          <Card className="flex flex-col gap-3 p-5" data-testid="customer-vault">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-h2">Gold Vault progress</h2>
              <p className="text-small text-ink-2">
                {v.status === "left" ? "Frozen: left the shop" : `${v.tier} tier`}
              </p>
            </div>
            <p className="text-body text-ink-2">
              {row.ingotSize
                ? `${v.progressLabel} towards ${erased ? "the" : "their"} next reward. ${count.format(row.ingotsCompleted)} ${row.ingotsCompleted === 1 ? "reward" : "rewards"} earned.`
                : "Your loyalty programme isn't set up yet."}
            </p>
            <div className="flex items-center gap-3">
              <ProgressBar
                className="flex-1"
                height={10}
                value={v.progressPercent / 100}
                label={`${v.name}: ${v.progressLabel}`}
              />
              <span className="text-h3 tabular-nums" data-testid="customer-progress">
                {v.progressPercent}%
              </span>
            </div>
          </Card>

          <Card className="flex flex-col gap-3 p-5">
            <div className="flex flex-col gap-1">
              <h2 className="text-h2">Purchase history</h2>
              <p className="text-body text-ink-2">
                Approved visits at your shop, newest first
                {history.length === HISTORY_ROWS ? ` (latest ${String(HISTORY_ROWS)})` : ""}.
              </p>
            </div>
            <PurchaseHistory name={v.name} lines={lines} />
          </Card>
        </div>

        <aside className="flex min-w-0 flex-col gap-4" aria-label="Actions">
          {canSend ? (
            <Card className="flex flex-col gap-3 p-5" data-testid="customer-offer">
              <div className="flex flex-col gap-1">
                <h2 className="text-h2">Private offer</h2>
                <p className="text-body text-ink-2">Something just for {first}.</p>
              </div>
              <PlanLockNotice reason={planView?.locks.offer ?? null} link={role === "owner"} />
              <PlanLock reason={planView?.locks.offer ?? null}>
                <SendPrivateOffer
                  shopId={shopId}
                  target={{ membershipId, name: v.name }}
                  country={country}
                  block
                />
              </PlanLock>
            </Card>
          ) : null}

          {erased ? null : (
            <Card className="flex flex-col gap-3 p-5" data-testid="customer-notes">
              <div className="flex flex-col gap-1">
                <h2 className="text-h2">Notes</h2>
                <p className="text-body text-ink-2">Internal notes about this customer.</p>
              </div>
              <PlanLockNotice reason={noteLock} link={role === "owner"} />
              <PlanLock reason={noteLock}>
                <MemberNote
                  shopId={shopId}
                  membershipId={membershipId}
                  initial={note?.body ?? ""}
                  updated={note ? `Last saved ${formatDateTime(note.updatedAt, country)}` : null}
                />
              </PlanLock>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}
