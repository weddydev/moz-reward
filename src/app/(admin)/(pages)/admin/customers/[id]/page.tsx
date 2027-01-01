import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { CustomerAgeCheck } from "@/features/admin/customers/CustomerAgeCheck";
import { CustomerBlockActions } from "@/features/admin/customers/CustomerBlockActions";
import { CustomerDataActions } from "@/features/admin/customers/CustomerDataActions";
import { CustomerRecoveryActions } from "@/features/admin/customers/CustomerRecoveryActions";
import {
  birthdayMonthText,
  CUSTOMER_STATE,
  customerStateKey,
  DATA_REQUEST_KIND,
  DATA_REQUEST_SOURCE,
  DATA_REQUEST_STATUS,
  displayName,
  memberIdText,
  RECOVERY_STATUS,
} from "@/features/admin/customers/view";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { gateAdminRoute } from "@/server/portal/gate";
import { readAdminCustomerDetail } from "@/server/services/admin-customers";
import { readAdminAgeCheck } from "@/server/services/age";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customer" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = new Intl.NumberFormat("en-GB");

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

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const None = ({ children }: { children: React.ReactNode }) => (
  <p className="text-body text-ink-2">{children}</p>
);

/**
 * One customer's admin page (P2-13, PRODUCT §16; plan §2, §8): profile (phone masked), memberships, data requests,
 * recoveries, blocks, the 18+ check (P4-03) and the last 20 audit rows about them, with the actions on them (block, recovery approve /
 * cancel, export and deletion requests, erase for the admin owner). Readers: admin owner and support; each view is
 * audited. An erased account shows "Former member" and no personal data. An unknown or malformed id is the 404
 * page; an admin account is managed on the Team page.
 */
export default async function AdminCustomerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/customers/[id]");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const c = await readAdminCustomerDetail(scope, id.toLowerCase());
  if (!c) notFound();
  const erased = c.state === "erased";
  const name = displayName(c.name);
  const live = !erased && !c.isAdmin;
  // P4-03: the 18+ row (an audited read of its own; none for an erased or admin account).
  const age = live ? await readAdminAgeCheck(scope, c.userId) : null;
  const exportOpen = c.requests.some((r) => r.kind === "export" && r.status === "pending");
  const state =
    CUSTOMER_STATE[
      customerStateKey({
        erased,
        blocked: c.state === "blocked",
        erasurePending: c.erasurePending,
      })
    ];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <Link
        href="/admin/customers"
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Customers
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-h1 min-w-0 [overflow-wrap:anywhere]">{name}</h1>
        <Badge tone={state.tone} className="shrink-0">
          <span data-testid="customer-state">{state.label}</span>
        </Badge>
        {c.memberId ? (
          <span className="text-ink-2 font-mono">{memberIdText(c.memberId)}</span>
        ) : null}
      </div>
      {c.isAdmin ? (
        <p className="text-body text-ink-2" data-testid="customer-admin-note">
          This is an admin account. Manage it on the{" "}
          <Link href="/admin/team" className="font-semibold underline">
            Team page
          </Link>
          .
        </p>
      ) : null}
      {c.inactiveSince ? (
        <p className="text-body text-ink-2" data-testid="customer-inactive-note">
          No sign-in for 24 months (flagged on {formatDate(c.inactiveSince)}). Review it: open a
          deletion request if the account should go.
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section id="customer-profile" title="Profile">
            {erased ? (
              <None>This account was erased. No personal details are kept.</None>
            ) : (
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Fact label="Email">
                  {c.email ?? "—"}
                  {c.email && !c.emailVerified ? (
                    <span className="text-small text-ink-2"> (not confirmed)</span>
                  ) : null}
                </Fact>
                <Fact label="Mobile">{c.maskedPhone ?? "—"}</Fact>
                <Fact label="Member ID">
                  <span className="font-mono">{c.memberId ? memberIdText(c.memberId) : "—"}</span>
                </Fact>
                <Fact label="Birthday month">{birthdayMonthText(c.birthdayMonth)}</Fact>
                <Fact label="Joined">{formatDate(c.createdAt)}</Fact>
                <Fact label="Last sign-in">
                  {c.lastSignInAt ? formatDateTime(c.lastSignInAt) : "—"}
                </Fact>
              </dl>
            )}
          </Section>

          {age ? (
            <Section id="customer-age-check" title="Age check">
              <CustomerAgeCheck
                userId={c.userId}
                confirmedOn={age.adultConfirmedAt ? formatDate(age.adultConfirmedAt) : null}
                refusedOn={age.refusedAt ? formatDate(age.refusedAt) : null}
              />
            </Section>
          ) : null}

          <Section id="customer-memberships" title="Memberships">
            {c.memberships.length === 0 ? (
              <None>Not a member of any shop yet.</None>
            ) : (
              <ul className="flex flex-col divide-y divide-[var(--line)]">
                {c.memberships.map((m) => (
                  <li key={m.shopId} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/shops/${m.shopId}`}
                        className="hit-44 inline-block font-semibold underline-offset-2 hover:underline"
                      >
                        {m.shopName}
                      </Link>
                      {m.leftAt ? <Badge tone="neutral">Left {formatDate(m.leftAt)}</Badge> : null}
                    </span>
                    <span className="text-small text-ink-2">
                      <span className="capitalize">{m.tier}</span> · {NUMBER.format(m.progressGold)}{" "}
                      gold · {NUMBER.format(m.ingotsCompleted)}{" "}
                      {m.ingotsCompleted === 1 ? "reward" : "rewards"} earned · joined{" "}
                      {formatDate(m.joinedAt)}
                      {m.lastVisitAt ? ` · last visit ${formatDate(m.lastVisitAt)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section id="customer-requests" title="Data requests">
            {c.requests.length === 0 ? (
              <None>No export or deletion requests.</None>
            ) : (
              <ul className="flex flex-col divide-y divide-[var(--line)]">
                {c.requests.map((r) => {
                  const s = DATA_REQUEST_STATUS[r.status];
                  return (
                    <li
                      key={r.id}
                      className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0"
                      data-testid="customer-request"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{DATA_REQUEST_KIND[r.kind]}</span>
                        <Badge tone={s.tone}>{s.label}</Badge>
                      </span>
                      <span className="text-small text-ink-2">
                        {DATA_REQUEST_SOURCE[r.source]} · asked {formatDate(r.requestedAt)} · due{" "}
                        {formatDate(r.dueAt)}
                        {r.finishedAt ? ` · finished ${formatDate(r.finishedAt)}` : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section id="customer-recoveries" title="Account recovery">
            {c.recoveries.length === 0 ? (
              <None>No recovery requests.</None>
            ) : (
              <ul className="flex flex-col divide-y divide-[var(--line)]">
                {c.recoveries.map((r) => {
                  const s = RECOVERY_STATUS[r.status];
                  return (
                    <li
                      key={r.id}
                      className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0"
                      data-testid="customer-recovery"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold [overflow-wrap:anywhere]">
                          To {r.newEmailMasked}
                        </span>
                        <Badge tone={s.tone}>{s.label}</Badge>
                      </span>
                      <span className="text-small text-ink-2">
                        Opened {formatDateTime(r.openedAt)}
                        {r.newEmailConfirmedAt ? " · new address confirmed" : ""}
                        {r.holdUntil && r.status === "approved"
                          ? ` · changes after ${formatDateTime(r.holdUntil)}`
                          : ""}
                      </span>
                      {live && (r.status === "open" || r.status === "approved") ? (
                        <CustomerRecoveryActions
                          recoveryId={r.id}
                          status={r.status}
                          approvable={r.newEmailConfirmedAt !== null && r.openedBy !== scope.userId}
                          approveNote={
                            r.openedBy === scope.userId
                              ? "You opened it, so a different admin approves it."
                              : r.newEmailConfirmedAt === null
                                ? "Waiting for the customer to confirm the new address."
                                : null
                          }
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section id="customer-blocks" title="Blocks">
            {c.blocks.length === 0 ? (
              <None>Never blocked.</None>
            ) : (
              <ul className="flex flex-col divide-y divide-[var(--line)]">
                {c.blocks.map((b) => (
                  <li
                    key={b.blockedAt.toISOString()}
                    className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0"
                  >
                    <span className="font-semibold">
                      Blocked {formatDateTime(b.blockedAt)}
                      {b.unblockedAt ? `, unblocked ${formatDateTime(b.unblockedAt)}` : ""}
                    </span>
                    {b.reason ? (
                      <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                        {b.reason}
                      </span>
                    ) : null}
                    {b.unblockReason ? (
                      <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                        Unblocked: {b.unblockReason}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section id="customer-history" title="Recent activity">
            {c.history.length === 0 ? (
              <None>Nothing logged yet.</None>
            ) : (
              <ul className="flex flex-col gap-1">
                {c.history.map((h, i) => (
                  <li
                    key={`${h.at.toISOString()}-${String(i)}`}
                    className="text-small flex flex-wrap gap-x-2"
                  >
                    <span className="text-ink-2 tabular-nums">{formatDateTime(h.at)}</span>
                    <span className="font-mono">{h.action}</span>
                    <span className="text-ink-2">({h.actorRole})</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        {live ? (
          <section aria-labelledby="customer-actions" data-testid="customer-actions">
            <Card className="flex flex-col gap-3 p-5">
              <h2 id="customer-actions" className="text-h3">
                Actions
              </h2>
              <CustomerBlockActions userId={c.userId} name={name} blocked={c.state === "blocked"} />
              <CustomerDataActions
                userId={c.userId}
                name={name}
                confirmWith={
                  c.memberId
                    ? { kind: "member", value: memberIdText(c.memberId) }
                    : { kind: "email", value: c.email ?? "" }
                }
                exportOpen={exportOpen}
                deletionOpen={c.erasurePending}
                canErase={scope.role === "owner"}
              />
            </Card>
          </section>
        ) : null}
      </div>
    </div>
  );
}
