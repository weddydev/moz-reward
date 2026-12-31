import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { SendPasswordLink } from "@/features/admin/password-link/PasswordLinkDialog";
import { passwordLinkNote } from "@/features/admin/password-link/view";
import { saveShopTaxNumberAction } from "@/features/admin/shops/actions";
import { ResetTwoStep } from "@/features/admin/shops/ResetTwoStep";
import { ShopActions } from "@/features/admin/shops/ShopActions";
import { ShopSocialLinks } from "@/features/admin/shops/ShopSocialLinks";
import { SHOP_STATUS } from "@/features/admin/shops/view";
import { FileDownloadButton } from "@/features/files/FileDownloadButton";
import { categoryLabel } from "@/features/landing/view";
import { TaxNumberCard } from "@/features/settings/TaxNumberCard";
import { formatDay } from "@/lib/billing";
import { formatDate, formatTime } from "@/lib/format-date";
import { formatMoney } from "@/lib/money";
import { adminShopActionProblem, closureRedeemUntil } from "@/lib/shop-admin";
import { type ResetLink, resetLinkState, type ResetLinkState } from "@/lib/staff-second-factor";
import { isAppError } from "@/server/errors";
import { gateAdminRoute } from "@/server/portal/gate";
import {
  type AdminShopDetail,
  readAdminShopDetail,
  SHOP_CLOSERS,
  SHOP_KPI_DAYS,
} from "@/server/services/admin-shops";
import { readShopTaxNumber } from "@/server/services/shop-tax-number";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Shop" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = new Intl.NumberFormat("en-GB");
const METHOD: Readonly<Record<string, string>> = {
  bank_transfer: "Bank transfer",
  card: "Card",
  cash: "Cash",
  other: "Other",
};

const RESET_LINK: Readonly<Record<ResetLinkState, (link: ResetLink) => string>> = {
  sending: () => "Two-step was reset. The link is on its way.",
  sent: (l) =>
    `Two-step was reset. The link works until ${formatTime(l.expiresAt)}, ${formatDate(l.expiresAt)}.`,
  not_sent: () => "Link not sent: reset again.",
  expired: () => "Link expired: reset again.",
};

async function load(
  scope: Parameters<typeof readAdminShopDetail>[0],
  id: string,
): Promise<AdminShopDetail> {
  try {
    return await readAdminShopDetail(scope, id.toLowerCase());
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") notFound();
    throw err;
  }
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-labelledby={id} data-testid={id}>
      <Card className="flex flex-col gap-3 p-5">
        <h2 id={id} className="text-h3">
          {title}
        </h2>
        {children}
      </Card>
    </section>
  );
}

/**
 * P5-14 (admin owner only: support gets no facts): Send password link and Reset two-step, or why not, and how the last link
 * of each stands. Someone on the admin team gets neither here (the Team page has both), nor does another shop's owner (that
 * shop's page has).
 */
function SignInHelp({
  shopId,
  member,
  facts,
  passwordLink,
  self,
}: {
  shopId: string;
  member: AdminShopDetail["staff"][number];
  facts: NonNullable<AdminShopDetail["resets"]>[number] | undefined;
  passwordLink: string | null;
  self: boolean;
}): React.JSX.Element | null {
  if (!facts || self) return null;
  const note = facts.isAdmin
    ? "Also on the admin team, so their two-step can't be reset here."
    : facts.ownerElsewhere
      ? "Owns another shop. Send a password link or reset their two-step from that shop's page."
      : null;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div className="text-small text-ink-2 flex min-w-0 flex-col">
        <p data-testid="two-step-link">
          {note ??
            (facts.link ? RESET_LINK[resetLinkState(facts.link, new Date())](facts.link) : "")}
        </p>
        {passwordLink === null ? null : <p data-testid="password-link-note">{passwordLink}</p>}
      </div>
      {note === null ? (
        // Right-aligned when the lines above wrap too; the margin takes back the ghost button's own padding.
        <div className="-mr-5 ml-auto flex flex-wrap justify-end">
          <SendPasswordLink
            target={{ userId: member.userId, name: member.name, shopId, role: member.role }}
          />
          <ResetTwoStep
            shopId={shopId}
            userId={member.userId}
            name={member.name}
            role={member.role}
            otherShops={facts.otherShops}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * One shop's admin page (P2-12, PRODUCT §16; plan §4): profile, KPIs over 30 days, team (names, roles, 2FA),
 * suspension history, and for the admin owner the plan, payments and invoices. The actions panel offers only what
 * the shop's status and the admin's role allow. Readers: admin owner and support; each view is audited. An unknown
 * or malformed id is the 404 page.
 */
export default async function AdminShopPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope, role, principal } = await gateAdminRoute("/admin/shops/[id]");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const page = await load(scope, id);
  const p = page.profile;
  const name = p.tradingName ?? p.name;
  const status = SHOP_STATUS[p.status];
  const archived = p.archivedAt !== null;
  // IC-5: with the billing facts (admin owner only), for a shop outside the UK whose invoices can still come.
  const hasTaxNumber = page.billing !== null && p.country !== "GB" && !archived;
  const taxNumber = hasTaxNumber ? await readShopTaxNumber(scope, p.id) : null;
  const allowed = (action: "suspend" | "restore" | "close"): boolean =>
    !archived && adminShopActionProblem(action, p.status) === null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <Link
        href="/admin/shops"
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Shops
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">{name}</h1>
        <Badge tone={status.tone} className="shrink-0">
          <span data-testid="shop-status">{archived ? "Archived" : status.label}</span>
        </Badge>
        <span className="text-ink-2 font-mono">{p.shopCode}</span>
      </div>
      {p.status === "closed" && p.closedAt ? (
        <p className="text-body text-ink-2" data-testid="shop-closed-note">
          Closed on {formatDate(p.closedAt)}.{" "}
          {archived
            ? "Its records were archived."
            : `Members can redeem rewards until ${formatDate(closureRedeemUntil(p.closedAt))}, then it is archived.`}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label={`Last ${String(SHOP_KPI_DAYS)} days`} data-testid="shop-kpis">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <KpiCard gilded label="Members" value={NUMBER.format(page.kpis.members)} />
              <KpiCard
                gilded
                label={`Visits, ${String(SHOP_KPI_DAYS)} days`}
                value={NUMBER.format(page.kpis.visits)}
              />
              <KpiCard
                gilded
                label={`Gold, ${String(SHOP_KPI_DAYS)} days`}
                value={NUMBER.format(page.kpis.gold)}
              />
              <KpiCard
                gilded
                label={`Redeemed, ${String(SHOP_KPI_DAYS)} days`}
                value={NUMBER.format(page.kpis.redeemed)}
              />
            </div>
          </section>

          <Section id="shop-profile" title="Profile">
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {p.tradingName && p.tradingName !== p.name ? (
                <div>
                  <dt className="text-small text-ink-2">Registered name</dt>
                  <dd className="text-body [overflow-wrap:anywhere]">{p.name}</dd>
                </div>
              ) : null}
              <div>
                <dt className="text-small text-ink-2">Category</dt>
                <dd className="text-body">{categoryLabel(p.category)}</dd>
              </div>
              <div>
                <dt className="text-small text-ink-2">Address</dt>
                <dd className="text-body [overflow-wrap:anywhere]">
                  {p.address.length > 0
                    ? p.address.map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))
                    : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-small text-ink-2">Phone</dt>
                <dd className="text-body">{p.phone ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-small text-ink-2">Joined</dt>
                <dd className="text-body">{formatDate(p.createdAt)}</dd>
              </div>
            </dl>
            <ShopSocialLinks
              shopId={p.id}
              shopName={name}
              links={p.socialLinks}
              canRemove={!archived}
            />
          </Section>

          <Section id="shop-staff" title="Team">
            {page.staff.length === 0 ? (
              <p className="text-body text-ink-2">Nobody has joined the team yet.</p>
            ) : (
              <ul className="divide-line flex flex-col divide-y">
                {page.staff.map((m) => (
                  <li
                    key={m.userId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    data-testid="shop-staff-row"
                  >
                    <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{m.name}</span>
                    <span className="flex flex-wrap gap-2">
                      <Badge tone={m.role === "owner" ? "business" : "neutral"}>
                        {m.role === "owner" ? "Owner" : "Staff"}
                      </Badge>
                      <Badge tone={m.twoFactor ? "open" : "warning"}>
                        {m.twoFactor ? "2FA on" : "2FA off"}
                      </Badge>
                      {m.active ? null : <Badge tone="closed">Removed</Badge>}
                    </span>
                    {m.active ? (
                      <SignInHelp
                        shopId={p.id}
                        member={m}
                        facts={page.resets?.find((r) => r.userId === m.userId)}
                        passwordLink={passwordLinkNote(
                          page.passwordLinks?.get(m.userId),
                          new Date(),
                        )}
                        self={m.userId === scope.userId}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {page.billing ? (
            <Section id="shop-billing" title="Plan and payments">
              <p className="text-body" data-testid="shop-plan">
                {page.billing.plan
                  ? page.billing.plan.type === "lifetime"
                    ? `Lifetime, since ${formatDay(page.billing.plan.startsOn)}`
                    : `Monthly, ${formatDay(page.billing.plan.startsOn)} to ${
                        page.billing.plan.expiresOn ? formatDay(page.billing.plan.expiresOn) : "—"
                      }`
                  : "No plan yet."}
              </p>
              {page.billing.payments.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <h3 className="text-small text-ink-2 font-semibold">Payments</h3>
                  <ul className="divide-line flex flex-col divide-y">
                    {page.billing.payments.map((pay) => (
                      <li
                        key={pay.id}
                        className="flex flex-wrap justify-between gap-2 py-2"
                        data-testid="shop-payment-row"
                      >
                        <span>
                          {formatDay(pay.paidOn)} ·{" "}
                          {pay.kind === "activation" ? "Activation" : "Renewal"} ·{" "}
                          {METHOD[pay.method] ?? pay.method}
                        </span>
                        <span className="font-semibold tabular-nums">
                          {formatMoney(pay.amountPence, pay.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {page.billing.invoices.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <h3 className="text-small text-ink-2 font-semibold">Invoices</h3>
                  <ul className="divide-line flex flex-col divide-y">
                    {page.billing.invoices.map((inv) => (
                      <li key={inv.id} className="flex flex-wrap justify-between gap-2 py-2">
                        {/* fix-qa-1212 Admin 1: fetched in the page; not ready or failed says so. */}
                        <FileDownloadButton
                          href={`/api/admin/invoices/${inv.id}`}
                          ariaLabel={`Download invoice ${inv.number} (PDF)`}
                          testId="shop-invoice-download"
                          retry
                          className="hit-44 font-mono font-semibold underline underline-offset-2"
                        >
                          {inv.number}
                        </FileDownloadButton>
                        <span className="tabular-nums">
                          {formatDay(inv.issuedOn)} · {formatMoney(inv.totalPence, inv.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Section>
          ) : null}

          {hasTaxNumber ? (
            <TaxNumberCard shopId={p.id} initial={taxNumber ?? ""} save={saveShopTaxNumberAction} />
          ) : null}

          <Section id="shop-suspensions" title="Suspensions">
            {page.suspensions.length === 0 ? (
              <p className="text-body text-ink-2">Never suspended.</p>
            ) : (
              <ul className="divide-line flex flex-col divide-y">
                {page.suspensions.map((s) => (
                  <li
                    key={s.id}
                    className="flex flex-col gap-1 py-2"
                    data-testid="shop-suspension-row"
                  >
                    <span className="font-semibold">
                      {formatDate(s.suspendedAt)} to{" "}
                      {s.restoredAt ? formatDate(s.restoredAt) : "now"}
                    </span>
                    <span className="text-small [overflow-wrap:anywhere] whitespace-pre-line">
                      {s.reason}
                    </span>
                    {s.restoreReason ? (
                      <span className="text-small text-ink-2 [overflow-wrap:anywhere] whitespace-pre-line">
                        Restored: {s.restoreReason}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className="min-w-0 lg:self-start">
          <ShopActions
            shopId={p.id}
            shopName={name}
            shopCode={p.shopCode}
            canViewAs={!archived && p.status !== "pending" && principal.shopRoles.length === 0}
            canSuspend={allowed("suspend")}
            canRestore={allowed("restore")}
            canClose={SHOP_CLOSERS.includes(role) && allowed("close")}
          />
        </div>
      </div>
    </div>
  );
}
