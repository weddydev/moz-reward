import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PushRebind } from "@/features/notifications/PushRebind";
import { CardOwnerGuard } from "./card-owner";
import { CardCacheGuard } from "./CardCacheGuard";

/**
 * P5-14: the root layout's part that tells every page whose phone it is, and ties this browser's push to the signed-in
 * account on every page (customer, shop, an admin's view of a shop, admin and public alike).
 */
vi.mock("server-only", () => ({}));
const jar = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ getAll: () => jar.names.map((name) => ({ name })) }),
}));
const principal = vi.hoisted(() => vi.fn());
vi.mock("@/server/authz/principal", () => ({ currentPrincipal: principal }));
vi.mock("@/server/services/member-qr", () => ({ cardOwnerTag: (id: string) => `tag-${id}` }));

const customer = { userId: "u1", mfaVerified: false, shopRoles: [], adminRole: null };

/** The guard's elements, whatever holds them. */
function parts(node: ReactNode): ReactElement<{ owner?: string | null; children?: ReactNode }>[] {
  if (Array.isArray(node)) return node.flatMap(parts);
  if (!isValidElement<{ owner?: string | null; children?: ReactNode }>(node)) return [];
  return typeof node.type === "function" ? [node] : parts(node.props.children);
}
const guard = async () => parts(await CardOwnerGuard());
const mounts = async () => (await guard()).filter((el) => el.type === PushRebind).length;

beforeEach(() => {
  jar.names = ["moz.session_token"];
  principal.mockReset();
});

describe("[P5-14] CardOwnerGuard", () => {
  it.each([
    ["a customer", customer],
    [
      "a shop's team",
      {
        ...customer,
        mfaVerified: true,
        shopRoles: [{ shopId: "s1", role: "staff", perAwardLimit: 1 }],
      },
    ],
    ["an admin", { ...customer, mfaVerified: true, adminRole: "support" }],
  ])("[P5-14] %s: the owner's tag, and push tied to the session once", async (_who, p) => {
    principal.mockResolvedValue(p);
    expect(await mounts()).toBe(1);
    expect((await guard()).find((el) => el.type === CardCacheGuard)?.props.owner).toBe("tag-u1");
  });

  it.each([
    ["shop team", { shopRoles: [{ shopId: "s1", role: "owner", perAwardLimit: null }] }],
    ["admin", { adminRole: "owner" }],
  ])(
    "[P5-14] a %s account still to pass its second step gets no push tied to it",
    async (_who, extra) => {
      principal.mockResolvedValue({ ...customer, ...extra });
      expect(await mounts()).toBe(0);
      expect((await guard())[0]?.props.owner).toBe("tag-u1");
    },
  );

  it("[P5-14] signed out, with or without an old cookie: no push code; without one, no session read either", async () => {
    principal.mockResolvedValue(null);
    expect(await mounts()).toBe(0);
    expect((await guard())[0]?.props.owner).toBeNull();
    principal.mockClear();
    jar.names = [];
    expect(await mounts()).toBe(0);
    expect(principal).not.toHaveBeenCalled();
  });

  it("[P5-14] a failed session read changes nothing on the phone", async () => {
    principal.mockRejectedValue(new Error("down"));
    expect(await guard()).toEqual([]);
  });
});
