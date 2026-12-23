"use server";

import { z } from "zod";
import { BIRTHDAY_INVALID, cleanPersonName, validBirthday } from "@/features/join/profile-input";
import { complaintInput } from "@/lib/complaints";
import { defineAction } from "@/server/actionTemplate";
import { requireAccountDeletion, requireCustomer, requireOwnAccount } from "@/server/authz";
import { allowedCountries, demoModeForRequest } from "@/server/demo-mode";
import { startOwnDeletion } from "@/server/services/account-deletion";
import { cancelOwnAccountRecovery } from "@/server/services/account-recovery";
import { makeOwnComplaint } from "@/server/services/complaints";
import { requestOwnDataExport } from "@/server/services/data-requests";
import { type ProfileEdit, updateOwnProfile } from "@/server/services/profile";

/**
 * Me's actions (P2-13 plan §4 [8]). The customer stops a move of their own login email during its 72-hour hold:
 * the account is always the session's (the definer matches `app.user_id`), the request the one named. The service
 * audits the cancel (`customer.recovery_cancel`, source `customer`) in the definer's transaction.
 */
export const cancelMyRecoveryAction = defineAction({
  name: "me.recovery.cancel",
  input: z.object({ recoveryId: z.uuid().transform((id) => id.toLowerCase()) }).strict(),
  authorize: (_input, p) => requireCustomer(p),
  // A safety action: a few presses a minute is plenty; refused (not waved through) when the limiter is down.
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  // Me is rendered per request; the notice refreshes it after the answer (router.refresh).
  handler: (input, scope, { ip }) =>
    cancelOwnAccountRecovery(scope, { recoveryId: input.recoveryId, ip }),
});

/**
 * P5-01 (plan §2): the customer deletes their own account from the confirm page. Nothing comes from the client but
 * the "I understand" tick: the account is the session's, the session's start comes from the policy (the service
 * wants a sign-in in the last 15 minutes). 5 an hour, refusals included, refused when the limiter is down. On
 * success every session is already gone (the definer), so the cookie is dead; the confirm then clears the device as
 * sign-out does and POSTs sign-out, whose response expires the auth cookies and carries `Clear-Site-Data`. The action
 * sets no cookie itself: a cookie write makes Next re-render the (now signed-out) confirm page, whose gate redirect
 * raced the client's own navigation (WebKit, DECISIONS 14 Dec "P5-01 step D" 6).
 */
export const deleteMyAccountAction = defineAction({
  name: "me.account.delete",
  input: z.object({ understood: z.literal(true) }).strict(),
  authorize: (_input, p) => requireAccountDeletion(p),
  rateLimit: { max: 5, windowSec: 3600, failMode: "closed" },
  handler: async (_input, ctx, { ip }) => {
    const started = await startOwnDeletion(ctx.scope, {
      sessionCreatedAt: ctx.sessionCreatedAt,
      ip,
    });
    return { status: started.status };
  },
});

/**
 * P5-01 (plan §3): Privacy and data → "Download my data". One open export at a time (asking again returns it), at
 * most 3 in 30 days, none while the account's deletion is under way (the service). The copy arrives by email and
 * on Me. A few presses a minute is plenty; refused when the limiter is down.
 */
export const requestMyDataExportAction = defineAction({
  name: "me.data.export",
  input: z.object({}).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (_input, scope, { ip }) => {
    const opened = await requestOwnDataExport(scope, { ip });
    return { status: opened.status, requestedAt: opened.request.requestedAt };
  },
});

/**
 * The edit-profile form's fields, cleaned and checked with the join flow's rules (the form only mirrors them). The
 * phone stays as typed: only the service knows the stored number, and an untouched field must keep it (DI-02).
 */
const profileEditInput = z
  .object({
    fullName: z.string().max(200),
    phone: z.string().max(40),
    birthdayDay: z.number().int().min(1, BIRTHDAY_INVALID).max(31, BIRTHDAY_INVALID).nullable(),
    birthdayMonth: z.number().int().min(1, BIRTHDAY_INVALID).max(12, BIRTHDAY_INVALID).nullable(),
  })
  .strict()
  .transform((p, ctx): ProfileEdit => {
    const name = cleanPersonName(p.fullName);
    if (!name.ok) ctx.addIssue({ code: "custom", path: ["fullName"], message: name.message });
    const day = p.birthdayDay;
    const month = p.birthdayMonth;
    const birthdayGiven = day !== null || month !== null;
    const birthdayOk = day !== null && month !== null && validBirthday(day, month);
    if (birthdayGiven && !birthdayOk)
      ctx.addIssue({ code: "custom", path: ["birthday"], message: BIRTHDAY_INVALID });
    if (!name.ok || (birthdayGiven && !birthdayOk)) return z.NEVER;
    return {
      fullName: name.value,
      phone: p.phone,
      birthday: birthdayOk ? { day, month } : null,
    };
  });

/**
 * P5-01 (plan §4 [6]): Me → Edit profile. The account is the session's; a phone change wants a sign-in in the last
 * 15 minutes (the service; REAUTH_REQUIRED otherwise) and mails a security notice. 20 an hour, refused when the
 * limiter is down.
 */
export const updateMyProfileAction = defineAction({
  name: "me.profile.update",
  input: profileEditInput,
  authorize: (_input, p) => requireOwnAccount(p),
  rateLimit: { max: 20, windowSec: 3600, failMode: "closed" },
  handler: async (input, ctx, { ip }) =>
    updateOwnProfile(ctx.scope, input, {
      sessionCreatedAt: ctx.sessionCreatedAt,
      ip,
      phoneCountries: allowedCountries(await demoModeForRequest()),
    }),
});

/**
 * P5-01 step E (C-314, plan §13): Privacy and data → "Make a complaint about my data". The account is the session's;
 * the text is cleaned and checked as the database checks it. 3 a day per person (refused when the limiter is down);
 * the service adds 1 a minute, at most 5 unresolved, and none while the account is being deleted.
 */
export const makeComplaintAction = defineAction({
  name: "me.complaint.make",
  input: complaintInput,
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 3, windowSec: 86_400, failMode: "closed" },
  handler: async (input, scope, { ip }) => {
    const made = await makeOwnComplaint(scope, { ...input, ip });
    return { id: made.id, ackDueAt: made.ackDueAt.toISOString() };
  },
});
