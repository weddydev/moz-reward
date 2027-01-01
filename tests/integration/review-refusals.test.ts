import { eq, sql } from "drizzle-orm";
import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DeleteAccountConfirmPage from "@/app/(customer)/(pages)/me/privacy/delete/page";
import { deleteMyAccountAction } from "@/features/me/actions";
import { DeleteStep } from "@/features/me/DeleteAccountForm";
import { newId } from "@/lib/id";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import { REVIEW_REFUSAL } from "@/server/auth/review-actions";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { testOwnerDb as db } from "@/server/db/client";
import { dataRequests, outbox, sessions, users } from "@/server/db/schema";
import { ensureReviewAccount } from "@/server/testing/review";
import { makeCustomerProfile, makeUser } from "../fixtures/factories";
import { truncateAll } from "../support/db";

/** W7 step 4c (C-327, docs/plans/review-account.md): what the review account is refused, through the real entry points. */
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, getAll: () => [], has: () => false }),
}));

const HOUR = 3_600_000;
const as = (userId: string, ageMs = 0) =>
  loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date(Date.now() - ageMs) });
let customer = "";

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_URL_MIGRATIONS ?? "");
  await ensureReviewAccount();
  customer = (await makeUser({ password: null })).id;
  await makeCustomerProfile(customer);
  for (const userId of [REVIEW_USER_ID, customer])
    await db()
      .insert(sessions)
      .values({
        id: newId(),
        userId,
        token: newId(),
        expiresAt: new Date(Date.now() + HOUR),
      });
});

/** What a deletion changes: the account's row and sessions, its requests, and every job (mail goes by one). */
const stateOf = async (userId: string) => ({
  user: await db().select().from(users).where(eq(users.id, userId)),
  sessions: (await db().select().from(sessions).where(eq(sessions.userId, userId))).length,
  requests: (await db().select().from(dataRequests).where(eq(dataRequests.userId, userId))).length,
  jobs: (
    await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(outbox)
  )[0]?.n,
});

/** The page's `DeleteStep`, its one async part (`Confirm`) rendered on the way. */
async function deleteStep(node: ReactNode): Promise<{ fresh: boolean } | null> {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = await deleteStep(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; fresh: boolean }>(node)) return null;
  if (node.type === DeleteStep) return node.props;
  if (typeof node.type === "function" && node.type.name === "Confirm")
    return deleteStep(await (node.type as (p: object) => Promise<ReactNode>)(node.props));
  return deleteStep(node.props.children);
}

describe("[P5-13] W7: Delete my account", () => {
  it("[P5-13] the review account gets the test-account note, however old its sign-in, and nothing changes", async () => {
    const before = await stateOf(REVIEW_USER_ID);
    expect(before).toMatchObject({ sessions: 1, requests: 0 });
    for (const age of [0, HOUR]) {
      const res = await runAsPrincipal(await as(REVIEW_USER_ID, age), () =>
        deleteMyAccountAction({ understood: true }),
      );
      expect(res).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN", message: REVIEW_REFUSAL },
      });
    }
    expect(await stateOf(REVIEW_USER_ID)).toEqual(before);
  });

  it("[P5-13] a customer's own deletion still starts: signed out, one request, its job queued", async () => {
    const before = await stateOf(customer);
    const res = await runAsPrincipal(await as(customer), () =>
      deleteMyAccountAction({ understood: true }),
    );
    expect(res).toMatchObject({ ok: true, data: { status: "started" } });
    const after = await stateOf(customer);
    expect(after).toMatchObject({ sessions: 0, requests: 1 });
    expect(after.jobs).toBeGreaterThan(before.jobs ?? 0);
  });

  it("[P5-13] the page: an hour after signing in the review account still gets the button, a customer signs in again", async () => {
    const fresh = async (userId: string, age: number) =>
      (await deleteStep(await runAsPrincipal(await as(userId, age), DeleteAccountConfirmPage)))
        ?.fresh;
    expect(await fresh(REVIEW_USER_ID, HOUR)).toBe(true);
    expect(await fresh(customer, HOUR)).toBe(false);
    expect(await fresh(customer, 0)).toBe(true);
  });
});
