"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireOwnAccount } from "@/server/authz";
import {
  signOutDevice,
  signOutEverywhere,
  signOutEverywhereElse,
} from "@/server/services/sessions";

/** Signed-in devices → "Sign out" on another device (any signed-in user, own sessions only). */
export const signOutOtherDevice = defineAction({
  name: "sessions.signOutOther",
  input: z.object({ sessionId: z.uuid() }).strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  handler: ({ sessionId }, { scope, sessionId: current }) =>
    signOutDevice(scope, current, sessionId),
});

/** Signed-in devices → "Sign out everywhere": every session of the caller, this device included. */
export const signOutAllDevices = defineAction({
  name: "sessions.signOutAll",
  input: z.object({}).strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  handler: async (_input, { scope }) => ({ ended: await signOutEverywhere(scope) }),
});

/** P5-01 (plan §4 [15]): "Sign out everywhere else": every other session of the caller; this device stays. */
export const signOutOtherDevices = defineAction({
  name: "sessions.signOutOthers",
  input: z.object({}).strict(),
  authorize: (_input, p) => requireOwnAccount(p),
  handler: async (_input, { scope, sessionId }) => ({
    ended: await signOutEverywhereElse(scope, sessionId),
  }),
});
