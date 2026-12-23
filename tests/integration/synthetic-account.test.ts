import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { sessionPastRoleLimit } from "@/server/auth/privileged";
import { streamDeadline } from "@/server/auth/stream-sessions";
import {
  SYNTHETIC_EMAIL,
  SYNTHETIC_SESSION_MAX_MS,
  SYNTHETIC_USER_ID,
} from "@/server/auth/synthetic-account";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { users } from "@/server/db/schema";
import { healthTick } from "@/server/jobs/health-monitor";
import { createAlerter } from "@/server/ops/alerts";
import { limiterRedis } from "@/server/security/rate-limit";
import { ensureSyntheticAccount } from "@/server/testing/synthetic";
import { makeShop, makeUser } from "../fixtures/factories";

/**
 * P5-12 step D (DECISIONS "P5-12 step D"; security design check M1, M2): the synthetic checks' account, created and
 * sealed by migration 0144. Nothing but a migration (or a local superuser) can give it a credential, a second factor,
 * a passkey, a membership, a staff or admin row, or change its id or email; its sessions end 15 minutes after they
 * start, whatever their expiry says.
 */
async function errorOf(run: () => Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await run();
  } catch (err) {
    const e = pgError(err);
    return { code: e.code ?? "THROWN", ...(e.constraint ? { message: e.constraint } : {}) };
  }
  return {};
}

const as = (role: string, q: ReturnType<typeof sql>) =>
  errorOf(() =>
    db().transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
      await tx.execute(q);
    }),
  );

beforeEach(async () => {
  await ensureSyntheticAccount();
});

describe("[P5-12] the synthetic checks' account (0144)", () => {
  it("[P5-12] exists with its fixed id and email, verified, with nothing attached", async () => {
    const [row] = await db().select().from(users).where(eq(users.id, SYNTHETIC_USER_ID));
    expect(row).toMatchObject({
      email: SYNTHETIC_EMAIL,
      emailVerified: true,
      twoFactorEnabled: false,
      blockedAt: null,
      erasedAt: null,
    });
  });

  it("[P5-12] the auth role can't delete it, change its id, email or verification, or add a credential", async () => {
    const id = SYNTHETIC_USER_ID;
    const sealed = { code: "42501", message: "users_synthetic_sealed" };
    expect(await as("moz_auth", sql`DELETE FROM users WHERE id = ${id}`)).toEqual(sealed);
    // An address: no grant for the auth role (0151); the seal stops a role that has one.
    const takeOver = sql`UPDATE users SET email = 'taken-over@example.test' WHERE id = ${id}`;
    expect(await as("moz_auth", takeOver)).toEqual({ code: "42501" });
    expect(await as("moz_erasure", takeOver)).toEqual(sealed);
    expect(
      await as("moz_auth", sql`UPDATE users SET email_verified = false WHERE id = ${id}`),
    ).toEqual(sealed);
    expect(
      await as("moz_auth", sql`UPDATE users SET two_factor_enabled = true WHERE id = ${id}`),
    ).toEqual(sealed);
    expect(
      await as(
        "moz_auth",
        sql`INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
            VALUES (gen_random_uuid(), gen_random_uuid()::text, 'credential', ${id}, 'hash', now(), now())`,
      ),
    ).toEqual({ code: "42501", message: "accounts_synthetic_sealed" });
    expect(
      await as(
        "moz_auth",
        sql`INSERT INTO two_factors (id, secret, backup_codes, user_id)
            VALUES (gen_random_uuid(), 'attacker', 'attacker', ${id})`,
      ),
    ).toEqual({ code: "42501", message: "two_factors_synthetic_sealed" });
    expect(
      await as(
        "moz_auth",
        sql`INSERT INTO passkeys (id, public_key, user_id, credential_id, counter, device_type, backed_up)
            VALUES (gen_random_uuid(), 'pk', ${id}, gen_random_uuid()::text, 0, 'singleDevice', false)`,
      ),
    ).toEqual({ code: "42501", message: "passkeys_synthetic_sealed" });
    // A display name and the sign-in time (set by a trigger on sessions) stay writable.
    expect(await as("moz_auth", sql`UPDATE users SET name = 'Synthetic' WHERE id = ${id}`)).toEqual(
      {},
    );
    expect(
      await as("moz_auth", sql`UPDATE users SET last_sign_in_at = now() WHERE id = ${id}`),
    ).toEqual({});
  });

  it("[P5-12] the worker role can't make it a member, staff or admin; moving a row onto it is refused too", async () => {
    const id = SYNTHETIC_USER_ID;
    const shop = await makeShop();
    expect(
      await as(
        "moz_worker",
        sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${newId()}, ${id}, ${shop.id})`,
      ),
    ).toEqual({ code: "42501", message: "memberships_synthetic_sealed" });
    expect(
      await as(
        "moz_worker",
        sql`INSERT INTO shop_staff (id, shop_id, user_id, role) VALUES (${newId()}, ${shop.id}, ${id}, 'staff')`,
      ),
    ).toEqual({ code: "42501", message: "shop_staff_synthetic_sealed" });
    expect(
      await as(
        "moz_worker",
        sql`INSERT INTO admin_members (user_id, role) VALUES (${id}, 'support')`,
      ),
    ).toEqual({ code: "42501", message: "admin_members_synthetic_sealed" });
    const other = await makeUser({ name: "Other customer" });
    const membership = newId();
    expect(
      await as(
        "moz_worker",
        sql`INSERT INTO memberships (id, user_id, shop_id) VALUES (${membership}, ${other.id}, ${shop.id})`,
      ),
    ).toEqual({});
    expect(
      await as("moz_worker", sql`UPDATE memberships SET user_id = ${id} WHERE id = ${membership}`),
    ).toEqual({ code: "42501", message: "memberships_synthetic_sealed" });
    // Every other account is untouched by the seal.
    expect(
      await as("moz_auth", sql`UPDATE users SET email_verified = false WHERE id = ${other.id}`),
    ).toEqual({});
  });

  it("[P5-12] its sessions end 15 minutes after they start, on pages and on streams; other customers' never", async () => {
    const now = Date.now();
    const started = (msAgo: number) => new Date(now - msAgo);
    expect(SYNTHETIC_SESSION_MAX_MS).toBe(15 * 60 * 1000);
    expect(
      await sessionPastRoleLimit(SYNTHETIC_USER_ID, started(SYNTHETIC_SESSION_MAX_MS), now),
    ).toBe(false);
    expect(
      await sessionPastRoleLimit(SYNTHETIC_USER_ID, started(SYNTHETIC_SESSION_MAX_MS + 1), now),
    ).toBe(true);
    const other = await makeUser({ name: "Long-lived customer", password: null });
    expect(await sessionPastRoleLimit(other.id, started(20 * 86_400_000), now)).toBe(false);
    const created = new Date(now - 60_000);
    expect(await streamDeadline(SYNTHETIC_USER_ID, created)).toBe(
      created.getTime() + SYNTHETIC_SESSION_MAX_MS,
    );
    expect(await streamDeadline(other.id, created)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("[P5-12] the health job deletes the synthetic account's stale sessions (design check M1)", () => {
  it("[P5-12] a session started more than 15 minutes ago goes; a newer one and other customers' stay", async () => {
    const other = await makeUser({ name: "Other customer", password: null });
    const insert = (userId: string, minutesAgo: number) =>
      db().execute(sql`
        INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
        VALUES (${newId()}, ${newId()}, ${userId}, now() + interval '30 days',
                now() - make_interval(mins => ${minutesAgo}), now())`);
    await insert(SYNTHETIC_USER_ID, 16);
    await insert(SYNTHETIC_USER_ID, 14);
    await insert(other.id, 60 * 24);
    const alerter = createAlerter({
      redis: limiterRedis,
      keyPrefix: `t-${newId()}`,
      send: () => Promise.resolve(),
    });
    await healthTick({ alerter });
    const left = await db().execute<{ user_id: string; age_min: number }>(sql`
      SELECT user_id, floor(extract(epoch FROM now() - created_at) / 60)::int AS age_min
        FROM sessions WHERE user_id IN (${SYNTHETIC_USER_ID}, ${other.id}) ORDER BY age_min`);
    expect([...left]).toEqual([
      { user_id: SYNTHETIC_USER_ID, age_min: 14 },
      { user_id: other.id, age_min: 60 * 24 },
    ]);
  });
});
