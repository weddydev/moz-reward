"use server";

import { cookies, headers } from "next/headers";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { defineAction } from "@/server/actionTemplate";
import { inviteCookie } from "@/server/auth/invite-cookie";
import { getSession } from "@/server/auth/session";
import {
  acceptInvite,
  INVITE_MESSAGES,
  INVITEE_SCOPE,
  startInviteAccount,
} from "@/server/auth/staff-invite";
import { AppError } from "@/server/errors";
import { emptyInput, inviteAccountInput, inviteTokenInput } from "./input";

/**
 * The invite page's actions (P2-04). Signed-out callers are let through (`public`): the invite token, held in an
 * HttpOnly cookie, is the only key, and the service re-checks it in the moz_invite definers on every step. Each
 * action has its own per-IP (or per-user) limit here, plus the shared per-IP invite limit in the service.
 */
const invitee = (): Promise<typeof INVITEE_SCOPE> => Promise.resolve(INVITEE_SCOPE);

async function heldToken(): Promise<string> {
  const token = (await cookies()).get(inviteCookie().name)?.value;
  if (!isInviteTokenShaped(token)) throw new AppError("NOT_FOUND", INVITE_MESSAGES.closed);
  return token;
}

/** Moves the token from the address bar into the HttpOnly cookie (the page then drops it from the URL). */
export const holdInviteAction = defineAction({
  name: "staff-invite.hold",
  public: true,
  openWhilePrivate: true,
  input: inviteTokenInput,
  authorize: invitee,
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: async (input): Promise<{ held: true }> => {
    const c = inviteCookie();
    (await cookies()).set(c.name, input.token, c.options);
    return { held: true };
  },
});

export const startInviteAccountAction = defineAction({
  name: "staff-invite.account",
  public: true,
  openWhilePrivate: true,
  input: inviteAccountInput.omit({ token: true }),
  authorize: invitee,
  rateLimit: { max: 10, windowSec: 60 * 10, failMode: "closed" },
  handler: async (input, _scope, { ip }) =>
    startInviteAccount({
      token: await heldToken(),
      name: input.name,
      password: input.password,
      session: await getSession(),
      ip,
    }),
});

export const acceptInviteAction = defineAction({
  name: "staff-invite.accept",
  public: true,
  openWhilePrivate: true,
  input: emptyInput,
  authorize: invitee,
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (_input, _scope, { ip }) => {
    const result = await acceptInvite({
      token: await heldToken(),
      session: await getSession(),
      ip,
      // An admin invite is accepted only from inside the admin IP allowlist (C-24, P2-15 L4).
      headers: await headers(),
    });
    const c = inviteCookie();
    (await cookies()).set(c.name, "", { ...c.options, maxAge: 0 });
    return result;
  },
});
